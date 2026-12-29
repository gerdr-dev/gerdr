// Package objstore talks to S3-compatible object storage (AWS S3, Cloudflare R2, MinIO…): the few calls folder sync
// needs (internal/syncer), written on the SDK's request signer alone. The SDK's S3 service client would add several
// megabytes to a backend people download at every update (docs/dev/UPDATE.md) for ten requests.
//
// Keys are ours (prefix, a sync's name, hex hashes), never file names, so only [A-Za-z0-9._/-] reaches a URL and
// nothing depends on how a server escapes the rest.
package objstore

import (
	"bytes"
	"context"
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
)

// Storage is one place files can be kept: a bucket and the key to it.
type Storage struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Endpoint string `json:"endpoint"` // https://<account>.r2.cloudflarestorage.com, http://127.0.0.1:9000, https://s3.<region>.amazonaws.com
	Region   string `json:"region,omitempty"`
	Bucket   string `json:"bucket"`
	Prefix   string `json:"prefix,omitempty"` // everything of Gerdr's goes under it
	// VirtualHost: the bucket in the host name (bucket.endpoint) instead of the path. AWS and the Chinese clouds want
	// it; MinIO and R2 take the path.
	VirtualHost bool   `json:"virtualHost,omitempty"`
	AccessKey   string `json:"accessKey"`
	Secret      string `json:"-"`
}

var (
	safeKey    = regexp.MustCompile(`^[A-Za-z0-9._/-]*$`)
	safeBucket = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]*$`)
)

// Validate normalizes the fields a person types and says what is wrong with them.
func (s *Storage) Validate() error {
	s.Endpoint = strings.TrimRight(strings.TrimSpace(s.Endpoint), "/")
	s.Bucket, s.Region, s.AccessKey = strings.TrimSpace(s.Bucket), strings.TrimSpace(s.Region), strings.TrimSpace(s.AccessKey)
	s.Prefix = strings.Trim(strings.TrimSpace(s.Prefix), "/")
	if s.Endpoint != "" && !strings.Contains(s.Endpoint, "://") {
		s.Endpoint = "https://" + s.Endpoint
		// A MinIO at home typed as 192.168.1.5:9000 speaks plain http
		if u, err := url.Parse(s.Endpoint); err == nil {
			if ip := net.ParseIP(u.Hostname()); u.Hostname() == "localhost" || ip != nil && (ip.IsLoopback() || ip.IsPrivate()) {
				s.Endpoint = "http" + strings.TrimPrefix(s.Endpoint, "https")
			}
		}
	}
	u, err := url.Parse(s.Endpoint)
	switch {
	case err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https"):
		return fmt.Errorf("endpoint: not an http(s) address: %q", s.Endpoint)
	case u.Path != "" || u.RawQuery != "" || u.User != nil:
		return errors.New("endpoint: only the address, without the bucket or a path")
	case !safeBucket.MatchString(s.Bucket):
		return fmt.Errorf("bucket: not a bucket name: %q", s.Bucket)
	case !safeKey.MatchString(s.Prefix) || strings.Contains(s.Prefix, "..") || strings.Contains(s.Prefix, "//"):
		return errors.New("prefix: letters, digits and . _ - / only")
	case s.AccessKey == "":
		return errors.New("accessKey: missing")
	}
	return nil
}

// ErrPrecondition: a conditional write lost (the object changed, or exists).
var ErrPrecondition = errors.New("the object changed meanwhile")

// Error is what the server answered when it refused.
type Error struct {
	Status  int
	Code    string
	Message string
}

func (e *Error) Error() string {
	if e.Code == "" {
		return fmt.Sprintf("storage: HTTP %d", e.Status)
	}
	return fmt.Sprintf("storage: %s: %s (HTTP %d)", e.Code, e.Message, e.Status)
}

// Client is one Storage's.
type Client struct {
	s      Storage
	http   *http.Client
	signer *v4.Signer
	// Stall: a transfer that moves no byte for this long is given up (a connection gone silent would hang for good)
	Stall time.Duration
}

func New(s Storage) *Client {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.ResponseHeaderTimeout = 90 * time.Second
	return &Client{
		s:      s,
		http:   &http.Client{Transport: t, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
		signer: v4.NewSigner(func(o *v4.SignerOptions) { o.DisableURIPathEscaping = true }),
		Stall:  60 * time.Second,
	}
}

const emptySha = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

func (c *Client) url(key string, q url.Values) string {
	if c.s.Prefix != "" && key != "" {
		key = c.s.Prefix + "/" + key
	}
	u, _ := url.Parse(c.s.Endpoint)
	if c.s.VirtualHost {
		u.Host = c.s.Bucket + "." + u.Host
		u.Path = "/" + key
	} else {
		u.Path = "/" + c.s.Bucket
		if key != "" {
			u.Path += "/" + key
		}
	}
	u.RawQuery = strings.ReplaceAll(q.Encode(), "+", "%20")
	return u.String()
}

// do signs and sends one request. sha: the body's sha256, which the server checks. The caller closes the body.
func (c *Client) do(ctx context.Context, method, key string, q url.Values, h map[string]string, body io.Reader, size int64, sha string) (*http.Response, error) {
	if !safeKey.MatchString(key) {
		return nil, fmt.Errorf("storage: bad key %q", key)
	}
	ctx, cancel := context.WithCancelCause(ctx)
	watch := time.AfterFunc(c.Stall+c.http.Transport.(*http.Transport).ResponseHeaderTimeout, func() { cancel(ErrStalled) })
	moved := func() { watch.Reset(c.Stall + 30*time.Second) }
	stop := func() { watch.Stop(); cancel(nil) }
	if body != nil && size > 0 {
		body = &movingReader{r: body, moved: moved}
	} else {
		body = nil
	}
	req, err := http.NewRequestWithContext(ctx, method, c.url(key, q), body)
	if err != nil {
		stop()
		return nil, err
	}
	req.ContentLength = size
	for k, v := range h {
		req.Header.Set(k, v)
	}
	if sha == "" {
		sha = emptySha
	}
	req.Header.Set("X-Amz-Content-Sha256", sha)
	region := c.s.Region
	if region == "" {
		region = "us-east-1" // what MinIO answers to; R2 takes it as auto
	}
	if err := c.signer.SignHTTP(ctx, aws.Credentials{AccessKeyID: c.s.AccessKey, SecretAccessKey: c.s.Secret}, req, sha, "s3", region, time.Now()); err != nil {
		stop()
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		if context.Cause(ctx) == ErrStalled {
			err = ErrStalled
		}
		stop()
		return nil, err
	}
	if res.StatusCode/100 == 2 {
		moved()
		res.Body = &body2{movingReader{r: res.Body, moved: moved}, res.Body, stop}
		return res, nil
	}
	defer stop()
	defer res.Body.Close()
	b, _ := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	var e struct{ Code, Message string }
	_ = xml.Unmarshal(b, &e)
	switch {
	case res.StatusCode == http.StatusNotModified:
		return nil, ErrNotModified
	case res.StatusCode == http.StatusPreconditionFailed, res.StatusCode == http.StatusConflict && e.Code == "ConditionalRequestConflict":
		return nil, ErrPrecondition
	case res.StatusCode == http.StatusNotFound && e.Code != "NoSuchBucket" && e.Code != "NoSuchUpload":
		return nil, &fs.PathError{Op: "get", Path: key, Err: fs.ErrNotExist}
	}
	return nil, &Error{res.StatusCode, e.Code, e.Message}
}

var (
	// ErrStalled: the transfer was given up because nothing moved any more
	ErrStalled = errors.New("storage: the connection stopped moving")
	// ErrNotModified: Get with the etag of what is there.
	ErrNotModified = errors.New("not modified")
)

type movingReader struct {
	r     io.Reader
	moved func()
}

func (m *movingReader) Read(p []byte) (int, error) {
	n, err := m.r.Read(p)
	if n > 0 {
		m.moved()
	}
	return n, err
}

type body2 struct {
	movingReader
	c    io.Closer
	stop func()
}

func (b *body2) Close() error { err := b.c.Close(); b.stop(); return err }

func drain(res *http.Response) {
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	res.Body.Close()
}

// Get opens an object from byte `from`. etag: what the caller has, answered with ErrNotModified when it still is that.
func (c *Client) Get(ctx context.Context, key, etag string, from int64) (io.ReadCloser, string, error) {
	h := map[string]string{"Accept-Encoding": "identity"}
	if etag != "" {
		h["If-None-Match"] = etag
	}
	if from > 0 {
		h["Range"] = fmt.Sprintf("bytes=%d-", from)
	}
	res, err := c.do(ctx, http.MethodGet, key, nil, h, nil, 0, "")
	if err != nil {
		return nil, "", err
	}
	if from > 0 && res.StatusCode != http.StatusPartialContent {
		res.Body.Close()
		return nil, "", errors.New("storage: ranges are not supported")
	}
	return res.Body, res.Header.Get("ETag"), nil
}

// Cond is a write's condition: IfMatch an etag, or IfNew (the key must not exist). Zero: overwrite.
type Cond struct {
	IfMatch string
	IfNew   bool
}

func (o Cond) headers() map[string]string {
	switch {
	case o.IfNew:
		return map[string]string{"If-None-Match": "*"}
	case o.IfMatch != "":
		return map[string]string{"If-Match": o.IfMatch}
	}
	return map[string]string{}
}

// Put writes an object in one request. sha is the body's sha256 in hex: the server refuses a body that isn't that.
func (c *Client) Put(ctx context.Context, key string, body io.Reader, size int64, sha string, cond Cond) (string, error) {
	h := cond.headers()
	if len(h) > 0 {
		// The answer to a condition that doesn't hold comes before the body is read, and the connection closes on what
		// is still being sent: a write error now and then in place of the 412. So the body waits for a yes
		// (DefaultTransport's ExpectContinueTimeout: a second, for a server that never says it)
		h["Expect"] = "100-continue"
	}
	res, err := c.do(ctx, http.MethodPut, key, nil, h, body, size, sha)
	if err != nil {
		return "", err
	}
	defer drain(res)
	return res.Header.Get("ETag"), nil
}

func (c *Client) PutBytes(ctx context.Context, key string, b []byte, cond Cond) (string, error) {
	h := sha256.Sum256(b)
	return c.Put(ctx, key, bytes.NewReader(b), int64(len(b)), hex.EncodeToString(h[:]), cond)
}

func (c *Client) Delete(ctx context.Context, key string) error {
	res, err := c.do(ctx, http.MethodDelete, key, nil, nil, nil, 0, "")
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	drain(res)
	return nil
}

// Object is one listed object; Key is without the storage's prefix.
type Object struct {
	Key      string
	Size     int64
	Modified time.Time
}

// List is every object under prefix.
func (c *Client) List(ctx context.Context, prefix string) ([]Object, error) {
	full, cut := prefix, 0
	if c.s.Prefix != "" {
		full, cut = c.s.Prefix+"/"+prefix, len(c.s.Prefix)+1
	}
	var out []Object
	token := ""
	for {
		q := url.Values{"list-type": {"2"}, "prefix": {full}}
		if token != "" {
			q.Set("continuation-token", token)
		}
		res, err := c.do(ctx, http.MethodGet, "", q, nil, nil, 0, "")
		if err != nil {
			return nil, err
		}
		var r struct {
			IsTruncated           bool
			NextContinuationToken string
			Contents              []struct {
				Key          string
				Size         int64
				LastModified time.Time
			}
		}
		err = xml.NewDecoder(res.Body).Decode(&r)
		res.Body.Close()
		if err != nil {
			return nil, fmt.Errorf("storage: list: %w", err)
		}
		for _, o := range r.Contents {
			if len(o.Key) > cut {
				out = append(out, Object{o.Key[cut:], o.Size, o.LastModified})
			}
		}
		if !r.IsTruncated || r.NextContinuationToken == "" {
			return out, nil
		}
		token = r.NextContinuationToken
	}
}

// PartSize: a file over it goes up in parts, so a connection that drops costs one part, not a 200 MB video. S3 takes
// 10000 parts at most, so a huge file gets bigger ones.
const PartSize = 16 << 20

func partSize(size int64) int64 {
	p := int64(PartSize)
	for size/p >= 9000 {
		p *= 2
	}
	return p
}

// PutParts uploads r (size bytes, sha256 sha) in parts. upload is an upload id from an earlier try ("" starts one); the
// id in use is given to started so the caller can keep it. Parts already there are not sent again. The file is hashed as it is read and nothing
// appears under key unless it is the content the caller named. moved: bytes done so far.
func (c *Client) PutParts(ctx context.Context, key string, r io.Reader, size int64, sha, upload string, started func(id string), moved func(int64)) error {
	have := map[int]string{}
	if upload != "" {
		var err error
		if have, err = c.parts(ctx, key, upload); err != nil {
			var e *Error
			if !errors.As(err, &e) && !errors.Is(err, fs.ErrNotExist) {
				return err // offline: the upload may still be there
			}
			upload, have = "", map[int]string{}
		}
	}
	if upload == "" {
		res, err := c.do(ctx, http.MethodPost, key, url.Values{"uploads": {""}}, nil, nil, 0, "")
		if err != nil {
			return err
		}
		var o struct{ UploadId string }
		err = xml.NewDecoder(res.Body).Decode(&o)
		res.Body.Close()
		if err != nil || o.UploadId == "" {
			return fmt.Errorf("storage: start of a multipart upload: %v", err)
		}
		upload = o.UploadId
	}
	started(upload)
	whole := sha256.New()
	buf := make([]byte, partSize(size))
	type part struct {
		PartNumber int
		ETag       string
	}
	var parts []part
	var done int64
	for n := 1; done < size; n++ {
		k, err := io.ReadFull(r, buf)
		if err != nil && !errors.Is(err, io.ErrUnexpectedEOF) {
			return ErrSource
		}
		b := buf[:k]
		whole.Write(b)
		m := md5.Sum(b)
		etag := have[n]
		if etag != hex.EncodeToString(m[:]) {
			h := sha256.Sum256(b)
			for try := 0; ; try++ {
				res, err := c.do(ctx, http.MethodPut, key, url.Values{"partNumber": {strconv.Itoa(n)}, "uploadId": {upload}}, nil, bytes.NewReader(b), int64(k), hex.EncodeToString(h[:]))
				if err == nil {
					etag = res.Header.Get("ETag")
					drain(res)
					break
				}
				if try == 2 || ctx.Err() != nil {
					return err
				}
				select {
				case <-time.After(time.Duration(try+1) * 2 * time.Second):
				case <-ctx.Done():
				}
			}
		} else {
			etag = `"` + etag + `"`
		}
		parts = append(parts, part{n, etag})
		done += int64(k)
		moved(done)
	}
	if hex.EncodeToString(whole.Sum(nil)) != sha {
		c.Abort(ctx, key, upload)
		started("")
		return ErrSource
	}
	b, _ := xml.Marshal(struct {
		XMLName xml.Name `xml:"CompleteMultipartUpload"`
		Part    []part
	}{Part: parts})
	h := sha256.Sum256(b)
	res, err := c.do(ctx, http.MethodPost, key, url.Values{"uploadId": {upload}}, map[string]string{"Content-Type": "application/xml"}, bytes.NewReader(b), int64(len(b)), hex.EncodeToString(h[:]))
	if err != nil {
		return err
	}
	defer res.Body.Close()
	// A failure here can come as 200 with an error in the body
	ans, err := io.ReadAll(io.LimitReader(res.Body, 64<<10))
	if err != nil {
		return err
	}
	var e struct {
		XMLName       xml.Name
		Code, Message string
	}
	if xml.Unmarshal(ans, &e) == nil && e.XMLName.Local == "Error" {
		return &Error{res.StatusCode, e.Code, e.Message}
	}
	started("")
	return nil
}

// ErrSource: the file being sent isn't what it was when the upload was planned (it is being written).
var ErrSource = errors.New("the file changed while it was being uploaded")

func (c *Client) Abort(ctx context.Context, key, upload string) {
	if res, err := c.do(ctx, http.MethodDelete, key, url.Values{"uploadId": {upload}}, nil, nil, 0, ""); err == nil {
		drain(res)
	}
}

func (c *Client) parts(ctx context.Context, key, upload string) (map[int]string, error) {
	out := map[int]string{}
	marker := ""
	for {
		q := url.Values{"uploadId": {upload}}
		if marker != "" {
			q.Set("part-number-marker", marker)
		}
		res, err := c.do(ctx, http.MethodGet, key, q, nil, nil, 0, "")
		if err != nil {
			return nil, err
		}
		var r struct {
			IsTruncated          bool
			NextPartNumberMarker string
			Part                 []struct {
				PartNumber int
				ETag       string
			}
		}
		err = xml.NewDecoder(res.Body).Decode(&r)
		res.Body.Close()
		if err != nil {
			return nil, err
		}
		for _, p := range r.Part {
			out[p.PartNumber] = strings.Trim(p.ETag, `"`)
		}
		if !r.IsTruncated || r.NextPartNumberMarker == "" {
			return out, nil
		}
		marker = r.NextPartNumberMarker
	}
}

// ErrNoConditions: the server takes writes with a condition and ignores it. Two computers syncing through it would
// overwrite each other's changes without either knowing, so it can't be used for that.
var ErrNoConditions = errors.New("this storage ignores conditional writes (If-Match / If-None-Match), which syncing from several computers needs")

// Test does what syncing will do once: write, read back, list, refuse the writes that must be refused, delete.
func (c *Client) Test(ctx context.Context) error {
	var id [6]byte
	h := sha256.Sum256([]byte(time.Now().String()))
	copy(id[:], h[:])
	key := "gerdr-test-" + hex.EncodeToString(id[:])
	etag, err := c.PutBytes(ctx, key, []byte("gerdr"), Cond{IfNew: true})
	if err != nil {
		return err
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		_ = c.Delete(ctx, key)
	}()
	r, _, err := c.Get(ctx, key, "", 0)
	if err != nil {
		return err
	}
	b, err := io.ReadAll(r)
	r.Close()
	if err != nil || string(b) != "gerdr" {
		return fmt.Errorf("storage: read back %q (%v)", b, err)
	}
	if l, err := c.List(ctx, key); err != nil {
		return err
	} else if len(l) != 1 {
		return errors.New("storage: an object just written isn't listed")
	}
	if _, err = c.PutBytes(ctx, key, []byte("again"), Cond{IfNew: true}); err == nil {
		return ErrNoConditions
	} else if !errors.Is(err, ErrPrecondition) {
		return err
	}
	wrong := md5.Sum([]byte("something else"))
	if _, err = c.PutBytes(ctx, key, []byte("again"), Cond{IfMatch: `"` + hex.EncodeToString(wrong[:]) + `"`}); err == nil {
		return ErrNoConditions
	} else if !errors.Is(err, ErrPrecondition) {
		return err
	}
	if _, err = c.PutBytes(ctx, key, []byte("again"), Cond{IfMatch: etag}); err != nil {
		return err
	}
	return nil
}
