package io.github.zbysir.gerdr

import org.json.JSONObject

/**
 * agent 状态一览的「挑哪几行、怎么说」—— 常驻通知（NoticeService）和桌面小部件（AgentsWidget）
 * 共用这一份。两处各写一遍的话，迟早一个把「等你」排最前、另一个不排。
 *
 * 数据是 `/api/app/agents` 回的那一份（每个会话一行：session / agent / status / workspace /
 * title / changed）。status 就是 gerdr 的会话状态：waiting（等你批准 / 回答）、running、
 * error、idle、starting —— 和 herdr 那套（blocked / working / done）不一样，gerdr 没有「跑完」
 * 这一档（跑完就是 idle，「没看过」是界面那边的未读标记，服务端不知道）。
 */
object Agents {
    class Summary(
        /** 「1 个等你 · 2 个在跑」/「40 个 agent 都停着」 */
        val title: String,
        /** 要逐行列的那些：等你 → 在跑；一个在动的都没有时是最近停下的 3 个 */
        val shown: List<JSONObject>,
        /** 「另有 37 个停着」这类尾注，没有就是 null */
        val foot: String?,
    )

    /**
     * 只逐行列「等你」和「在跑」的：一台机器上几十个会话是常态，停着的全铺出来，
     * 要看的那几行就被埋了。停着的（含出错的）汇成一句尾注。
     */
    fun summarize(list: List<JSONObject>): Summary {
        val sorted = list.sortedBy { rank(it.optString("status")) }
        val wait = list.count { it.optString("status") == "waiting" }
        val run = list.count { it.optString("status") == "running" }
        val title = when {
            list.isEmpty() -> L("没有 agent", "No agents")
            wait == 0 && run == 0 -> L("${list.size} 个 agent 都停着", if (list.size == 1) "1 agent, idle" else "${list.size} agents, all idle")
            else -> listOfNotNull(
                if (wait > 0) L("$wait 个等你", "$wait waiting for you") else null,
                if (run > 0) L("$run 个在跑", "$run running") else null,
            ).joinToString(" · ")
        }
        val active = sorted.filter { active(it.optString("status")) }
        val shown = active.ifEmpty { list.sortedByDescending { it.optLong("changed") }.take(3) }
        val idle = list.size - active.size
        val foot = when {
            list.isEmpty() -> null
            active.isEmpty() -> L("${list.size} 个都停着", if (list.size == 1) "Idle" else "All ${list.size} idle")
            idle > 0 -> L("另有 $idle 个停着", "$idle more idle")
            else -> null
        }
        return Summary(title, shown, foot)
    }

    /** 「在动」= 等你 + 在跑。常驻通知的日志、一览挑行都按这个 */
    fun active(status: String) = status == "waiting" || status == "running"

    /** 「在跑」只画一个黄点：它是常态，一屏都是两个字反而看不出谁在等你 */
    fun label(status: String) = when (status) {
        "waiting" -> L("等你", "Waiting")
        "running" -> "●"
        "error" -> L("出错", "Error")
        "idle" -> L("空闲", "Idle")
        "starting" -> L("启动", "Starting")
        else -> status.ifEmpty { "?" }
    }

    /** 和网页那边同一套意思：等你 / 出错红、在跑黄、空闲灰（见 index.css 的 bad / warn / muted） */
    fun color(status: String) = when (status) {
        "waiting", "error" -> 0xFFEF4444.toInt()
        "running" -> 0xFFEAB308.toInt()
        else -> 0xFF9CA3AF.toInt()
    }

    /** 一行的正文：「项目 · 标题」（没有标题就用 agent 名） */
    fun what(a: JSONObject): String {
        val t = a.optString("title").ifEmpty { a.optString("agent") }
        return listOf(a.optString("workspace"), t).filter { it.isNotEmpty() }.joinToString(" · ")
    }

    /** 纯文字的一行（通知收起时的 contentText、无障碍读的那句） */
    fun line(a: JSONObject) = "${label(a.optString("status"))} ${what(a)}"

    private fun rank(status: String) = when (status) {
        "waiting" -> 0
        "running" -> 1
        "error" -> 2
        else -> 3
    }
}
