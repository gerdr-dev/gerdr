package chromeext

import "encoding/json"

// maxPostData is the largest request body a Network.requestWillBeSent event carries (bytes; DevTools' own limit).
const maxPostData = 64 << 10

// CapPostData returns the params to send for a DevTools command: Network.enable always gets a maxPostDataSize, any other
// command its params as they are.
//
// Without one (or with 0) Chrome puts the whole body in the event, twice (a string and base64). A page posting raw
// 1920x1080 frames to a local recorder (8.3 MB each) made one 44.7 MB event per frame; each is stringified in the desktop
// App's main process on its way here, whose V8 heap ran out, and the whole App crashed (twice within two minutes).
// Nothing here reads bodies from the event. Every way a command reaches a page goes through this, not only our own
// Network.enable: a client on the endpoint (puppeteer, Playwright) enabling it again would lift the limit.
func CapPostData(method string, params any) any {
	if method != "Network.enable" {
		return params
	}
	p := map[string]any{}
	if params != nil {
		if b, err := json.Marshal(params); err == nil {
			_ = json.Unmarshal(b, &p)
		}
		if p == nil { // params was null
			p = map[string]any{}
		}
	}
	if n, ok := p["maxPostDataSize"].(float64); !ok || n <= 0 || n > maxPostData {
		p["maxPostDataSize"] = maxPostData
	}
	return p
}
