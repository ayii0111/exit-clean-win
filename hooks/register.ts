/*
## 指令功能概述:
exit-clean 的 Windows 版：離開目前的 Claude Code session，並永久刪除這個 session 的對話紀錄檔
（%USERPROFILE%\.claude\projects\...\<session id>.jsonl）。
為了避免誤刪，預設會先「武裝」並要求確認；確認後呼叫 hooks\delete-and-exit.ps1 找出 CC 主程序，
用 WMI 開一個不屬於 CC 的背景程序等 CC 結束後刪檔，再執行 /exit 讓 CC 正常結束（終端機模式由 CC 自己恢復）。
每次刪除都會記錄在 ~\.claude\exit-clean.log。

## 指令用法:
- 指令抽象格式: /exit-clean [y]
- /exit-clean: 進入確認階段（武裝），顯示警告，等待用戶下一則輸入：
    - 輸入 y / yes / 是 → 離開並刪除 session
    - 輸入 n / no / 否 → 取消
    - 輸入其他內容 → 解除武裝，該內容當作一般 prompt 照常送出
- /exit-clean y: 略過確認，直接離開並刪除 session（y / yes / 是 皆可）

## 安全機制:
- 只刪除 CC 告知的 transcript_path，而且檔名必須等於當前 session id；不符就取消（避免 /clear 或 resume 後用到舊路徑而誤刪）
- 武裝狀態在 SessionStart 時清空，resume 後的第一句 y 不會觸發刪除
- 確認或取消時用 classic.UserPromptSubmit 的 preventContinuation 攔截，這則輸入不會送給模型
- /exit 沒讓 CC 在寬限時間（15 秒）內結束時，背景程序改用 taskkill 強制結束；連強制結束都失敗就不刪檔，
  避免 CC 之後正常結束時仍把檔案刪掉

## 與 macOS 版的差異:
- Windows 的 console 程式沒有 SIGTERM，所以由 mod 執行 /exit 讓 CC 正常結束；
  只有 /exit 被拒絕或逾時才用 taskkill /T /F（強制結束會讓終端機殘留滑鼠追蹤等模式）
*/
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {} from '../types'

const COMMAND = 'exit-clean'

const armedAt = atom({ plugin: 'exit-clean-win', key: 'armedAt' } as const, null)
const transcriptPath = atom({ plugin: 'exit-clean-win', key: 'transcriptPath' } as const, null)

const CONFIRM = new Set(['y', 'yes', '是'])
const CANCEL = new Set(['n', 'no', '否'])

const normalize = (text: string) => text.trim().split(/\s+/).join(' ').toLowerCase()

// 成功時 CC 會被終止，這個函式不一定回得來；回傳值只有失敗時才會被用到。
async function deleteAndExit($: EngineInterface) {
  await update($, armedAt, () => null)

  const { platform } = await $.session.info()
  if (platform !== 'windows') return `這是 exit-clean 的 Windows 版，目前系統是 ${platform ?? 'unknown'}；請改裝 exit-clean`

  // 只刪 CC 告知的 transcript_path，且檔名必須是當前 session id，
  // 避免 /clear 或 resume 後用到舊路徑而誤刪。
  const path = await read($, transcriptPath)
  const id = await $.session.id()

  const fileName = path?.split(/[\\/]/).pop()?.toLowerCase()
  if (path === null || fileName !== `${id}.jsonl`.toLowerCase()) {
    return '找不到此 session 檔，已取消'
  }

  const root = $.plugin.root.replace(/[\\/]+$/, '')
  const { exitCode, stdout } = await $.process.run([
    'powershell.exe',
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    `${root}\\hooks\\delete-and-exit.ps1`,
    '-SessionId',
    id,
    '-SessionFile',
    path,
    '-MsgNoClaude',
    '找不到 CC 主程序，已取消',
    '-MsgKillFailed',
    '無法結束 CC，已取消',
  ], { timeoutMs: 60_000 })

  if (exitCode !== 0) return stdout.trim() || '刪除失敗，已取消'

  // 背景刪檔程序已在等 CC 結束。用 /exit 讓 CC 正常離開：它會自己關掉滑鼠追蹤、
  // 鍵盤回報等終端機模式；taskkill 強制結束會讓這些模式殘留，滑鼠一動 PowerShell
  // 就被灌進一串控制碼。$.command.run 在回合等待的 hook 裡會被拒絕，所以用計時器
  // 延到 hook 之外執行。/exit 被拒絕時才退回 taskkill；連 /exit 都沒送出時，背景
  // 程序過了寬限時間也會自己 taskkill。
  const ccPid = /cc_pid=(\d+)/.exec(stdout)?.[1]
  $.clock.after(200, () => {
    $.command.run({ command: 'exit' }).catch(async () => {
      if (ccPid) await $.process.run(['taskkill.exe', '/PID', ccPid, '/T', '/F'])
    })
  })

  return '正在離開並刪除 session…'
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: '(exit-clean) 退出並刪除當前 session',
      argumentHint: '[y]',
    })

    return next(e)
  })

  // command.run 的輸入沒有 transcript_path，從 classic 事件記下來。
  // 武裝狀態不跨 session 啟動保留，避免 resume 後第一句 y 就誤刪。
  on('classic.SessionStart', async ($, e, next) => {
    await update($, transcriptPath, () => e.transcript_path)
    await update($, armedAt, () => null)

    return next(e)
  })

  // 確認階段放在 classic.UserPromptSubmit：preventContinuation 會中止 prompt 並清空輸入框，
  // 而 prompt.submit 的 { drop } 會把文字放回輸入框。
  on('classic.UserPromptSubmit', async ($, e, next) => {
    await update($, transcriptPath, () => e.transcript_path)

    const armed = await read($, armedAt)
    const answer = normalize(e.prompt)

    // /exit-clean 本身交給 command.run，不動武裝狀態
    if (armed === null || answer === `/${COMMAND}` || answer.startsWith(`/${COMMAND} `)) {
      return next(e)
    }

    await update($, armedAt, () => null)

    if (CONFIRM.has(answer)) {
      return { preventContinuation: true, stopReason: await deleteAndExit($) }
    }

    if (CANCEL.has(answer)) {
      return { preventContinuation: true, stopReason: '已取消' }
    }

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    if (CONFIRM.has(normalize(e.args))) {
      $.ui.log(await deleteAndExit($))

      return {}
    }

    const now = await $.clock.now()
    await update($, armedAt, () => now)
    $.ui.log(`⚠️ 確定要離開並刪除此 session？輸入 y 確認、n 取消（或直接輸入 /${COMMAND} y）`)

    return {}
  })
}
