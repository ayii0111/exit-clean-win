# exit-clean-win

Claude Code 的 `/exit-clean` 指令（Windows 版）：離開目前的 session，並永久刪除這個 session 的對話紀錄檔（`%USERPROFILE%\.claude\projects\…\<session id>.jsonl`）。

對應 macOS 上的 [exit-clean](https://github.com/ayii0111/exit-clean)。

## 需求

- Windows 10 x64 以上，內建的 Windows PowerShell 5.1
- [Claude Code](https://docs.claude.com/en/docs/claude-code)

## 安裝

一鍵安裝：

```powershell
irm https://raw.githubusercontent.com/ayii0111/exit-clean-win/main/install.ps1 | iex
```

或先下載、檢視內容後再執行：

```powershell
irm https://raw.githubusercontent.com/ayii0111/exit-clean-win/main/install.ps1 -OutFile install.ps1
# 使用者自行檢視內容
.\install.ps1
```

也可以在 Claude Code 中直接安裝：`/plugin install exit-clean-win --marketplace ayii0111/exit-clean-win`

安裝後重開 Claude Code，或在其中執行 `/reload-plugins`。重新執行安裝指令即可更新。

## 移除

```powershell
irm https://raw.githubusercontent.com/ayii0111/exit-clean-win/main/uninstall.ps1 | iex
```

## 用法

- `/exit-clean`：顯示警告並等待確認，下一則輸入：
  - `y` / `yes` / `是` → 離開並刪除 session
  - `n` / `no` / `否` → 取消
  - 其他內容 → 取消確認，該內容照常送出
- `/exit-clean y`：略過確認，直接離開並刪除

## 安全機制

- 只刪除 Claude Code 告知的 session 檔，且檔名必須等於當前 session id，不符就取消
- 確認狀態在 session 啟動時清空，resume 後的第一句 `y` 不會觸發刪除
- 確認與取消的那則輸入不會送給模型
- 每次刪除都記錄在 `%USERPROFILE%\.claude\exit-clean.log`

## 與 macOS 版的差異

- 刪除流程由 `hooks\delete-and-exit.ps1` 處理：沿著父程序找到 `claude.exe`（npm 安裝則是執行 claude 的 `node.exe`），用 WMI 開一個不屬於 Claude Code 的背景程序，等 Claude Code 結束 0.5 秒後刪檔
- Windows 的主控台程式沒有 SIGTERM，所以背景程序啟動後，由 mod 執行 `/exit` 讓 Claude Code 正常結束；Claude Code 會自己關掉滑鼠追蹤等終端機模式，離開後 PowerShell 不會被灌進一串控制碼
- `/exit` 被拒絕，或 Claude Code 15 秒內沒有結束時，才改用 `taskkill /T /F` 強制結束（連同它開的 MCP server 等子程序）；連強制結束都失敗就不刪檔，避免之後正常離開時仍刪掉檔案
- 不能和 macOS 版同時安裝（兩者都註冊 `/exit-clean`）
