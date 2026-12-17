# 小手机 · 安卓壳（com.luckyflower.smallphone）

**这个目录里只有一份成品壳，没有壳的源码工程。**

- 壳本体：`user-shell/base.apk`
- 包名：`com.luckyflower.smallphone`
- 当前版本：versionCode 15 / versionName 2.5.1
- 签名身份：`CN=SmallPhone, OU=LF, L=Shanghai`，SHA256 `a489a5e5…b9d909`
  （与手机里已装的包同一把钥匙，所以能覆盖安装、不丢数据）

## CI 做什么

`.github/workflows/android-shell.yml` 只做三件事，**不编译任何源码**：

1. 跑 `user-shell/patch_apk.py`：把 dex 里的站点域名做等长替换成 `SHELL_SITE_URL`，
   重算 dex 头的 Adler-32 和 SHA-1，剥掉旧签名；
2. 守卫检查：确认产物 dex 里有 `com/luckyflower/smallphone`、`setSaveEnabled`、`ai-virtual-phone`，
   不是用户的壳就直接失败（防止再拿错壳发出去）；
3. `zipalign` + 用仓库 Secrets 里的 keystore 重签，产出 artifact `float-shell`。

> 2026-12-17 起，仓库里那套上游模板壳（`android-shell/app` 的 Kotlin 源码、
> `build.gradle` / `settings.gradle` / `gradle.properties`）已删除。
> 那个模板的包名是 `app.floatphone.shell`，和用户的壳完全不是一个 App，
> 编出来的包装上去是另一个东西。**不要再恢复它。**

## 改壳的正确流程

壳没有源码，改壳 = 反编译改 smali 再签回去：

```powershell
# 1. 反编译
java -jar tools\apktool.jar d user-shell\base.apk -o work\dec -f

# 2. 改 smali（例：MainActivity.smali 里的 onSaveInstanceState / onCreate）

# 3. 回编译
java -jar tools\apktool.jar b work\dec -o work\out-unsigned.apk

# 4. 用同一把钥匙签名 + 对齐（别名和密码都是 luckyflower）
java -jar tools\uber.jar -a work\out-unsigned.apk -o work\signed `
  --ks tools\ks.jks --ksAlias luckyflower --ksPass luckyflower --ksKeyPass luckyflower

# 5. 把 work\signed\out-aligned-signed.apk 覆盖成 user-shell\base.apk，然后 push
```

签名后必须核对证书 SHA256 是 `a489a5e5f7c9f893e3c5f4e64cf898177547e276d1aed4f8f76109b3ecb9d909`，
不一致就说明用错了 keystore，装上去会要求卸载重装、数据全丢。

## 已修的历史问题

| 版本 | 问题 | 改法 |
| --- | --- | --- |
| 2.5.1（本次） | 切后台/锁屏崩 `TransactionTooLargeException`（`WEBVIEW_CHROMIUM_STATE` ~938 KB） | `onSaveInstanceState` 不再调 `webView.saveState()`；`onCreate` 里补 `setSaveEnabled(false)` + `setSaveFromParentEnabled(false)` |
