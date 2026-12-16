# 用户自己的壳（base.apk）

这里放的是**用户本人在用的那套壳**，不是仓库里 Gradle 拼出来的通用壳。

`base.apk` 现状：`com.luckyflower.smallphone`，app_name `float`，versionName 2.5.1 / versionCode 15，
minSdk 23 / targetSdk 34，3 个 dex（1.8K + 34.6K + 21.6K），只有 15 个 zip 条目。
相对通用壳，它自带这些能力（通用壳里没有）：

- `assets/download-bridge.js`（8.4KB）导出桥：劫持 blob:/data: 下载、`window.open(blob)`、`a[download]`
- 分块落盘 `openSink / writeChunk / closeSink / abortSink`（512KB 一块，落到 `下载/小手机/`）
- `saveBase64` 兜底、写剪贴板、toast
- `downloadUrl` 走系统下载器 + 通知栏进度
- diag 诊断（error / unhandledrejection / console.error / fetch / xhr → `诊断日志_*.txt`）
- 崩溃日志 `last-crash.txt` + 启动提示
- KeepAlive 前台服务保活、Notify 角色消息通知、渲染进程崩溃恢复

## 构建怎么走

`.github/workflows/android-shell.yml` 干的事：

1. `patch_apk.py` 把 `base.apk` 里 `classes*.dex` 的旧域名等长替换成 `SHELL_SITE_URL`；
2. 重算被改过那个 dex 的头部 Adler-32（offset 8）与 SHA-1（offset 12）——**不重算就会闪退**；
3. 丢掉旧签名文件（`META-INF/LUCKYFLO.*`），zipalign + apksigner 重签（签名 secrets 见下）；
4. 产物 `float-shell.apk`，除目标 dex 与签名外，其余条目字节级与 `base.apk` 相同。

约束：新旧域名**必须等长**（Netlify 自动后缀固定 4 位，一般没问题）。
换成自定义域名时长度会变，脚本会直接报错退出，不要绕过。

## 签名 Secrets

| Secret | 说明 |
| --- | --- |
| `SHELL_KEYSTORE_BASE64` | keystore 的 base64（`base64 -w0 shell.keystore`） |
| `SHELL_KEYSTORE_PASSWORD` | store password |
| `SHELL_KEY_ALIAS` | key alias |
| `SHELL_KEY_PASSWORD` | key password |

四项缺任意一项，工作流只产出**未签名** APK（能跑但装不上去，或需要卸载重装丢数据）。
必须用原来那把证书签，才能覆盖安装、保住 WebView 里的 localStorage（角色、日程都在那儿）。

## 换壳 / 升版本

直接拿新的 APK 覆盖 `base.apk` 同名文件提交即可，脚本会重新找域名、重新算校验和。
想同时换站点：改仓库变量 `SHELL_SITE_URL`，或在手动触发工作流时填 `site_url`。
