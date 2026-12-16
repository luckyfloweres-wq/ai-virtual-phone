#!/usr/bin/env python3
"""把「原壳」APK 打成本站可用的壳：只改 dex 里的站点域名，别的一律不动。

用法：
    python3 patch_apk.py base.apk out.apk https://your-site.netlify.app

做的事：
  1. 在所有 classes*.dex 里找到形如 ai-virtual-phone-xxxx.netlify.app 的旧域名；
  2. 用等长替换换成新域名（长度必须一致，否则直接报错退出）；
  3. 重算被改过 dex 头部的 Adler-32（offset 8）与 SHA-1（offset 12），
     不重算的话安卓启动时校验失败，表现就是闪退；
  4. 丢掉旧签名文件（META-INF/*.RSA|*.SF|*.MF|*.DSA|*.EC），留给 apksigner 重签；
  5. 其余所有条目（AndroidManifest、resources.arsc、assets/、res/）原样按原压缩方式写回。
"""

import hashlib
import re
import sys
import zipfile

SIGNATURE_SUFFIXES = (".RSA", ".SF", ".MF", ".DSA", ".EC")
DOMAIN_RE = re.compile(rb"ai-virtual-phone-[a-z0-9]+\.netlify\.app")
URL_RE = re.compile(rb"https://ai-virtual-phone-[a-z0-9]+\.netlify\.app")


def adler32(data: bytes) -> int:
    a, b = 1, 0
    for byte in data:
        a = (a + byte) % 65521
        b = (b + a) % 65521
    return (b << 16) | a


def fix_dex_header(dex: bytearray) -> None:
    sha = hashlib.sha1(bytes(dex[32:])).digest()
    dex[12:32] = sha
    dex[8:12] = adler32(bytes(dex[12:])).to_bytes(4, "little")


def patch_dex(data: bytes, old_host: bytes, new_host: bytes) -> bytes:
    dex = bytearray(data.replace(old_host, new_host))
    fix_dex_header(dex)
    return bytes(dex)


def main() -> int:
    if len(sys.argv) != 4:
        print(__doc__)
        return 2
    base_path, out_path, new_url = sys.argv[1], sys.argv[2], sys.argv[3].rstrip("/")
    if not new_url.startswith("https://"):
        new_url = "https://" + new_url

    src = zipfile.ZipFile(base_path)
    dex_entries = [n for n in src.namelist() if re.fullmatch(r"classes\d*\.dex", n)]

    old_host = None
    for name in dex_entries:
        m = DOMAIN_RE.search(src.read(name))
        if m:
            old_host = m.group(0)
            break
    if old_host is None:
        print("× 这个 base.apk 里没找到旧域名，可能已经被改过", file=sys.stderr)
        return 1

    host = new_url.split("://", 1)[1].encode()
    dex_name = b"classes2.dex"
    print(f"旧域名：{old_host.decode()}")
    print(f"新域名：{host.decode()}")
    if len(host) != len(old_host):
        print(
            "× 新旧域名长度不同（{} vs {}），无法原位替换。\n"
            "  Netlify 自动生成的站点后缀固定 4 位，长度一般一致；\n"
            "  换成自定义域名或更长的站点名时，请改用 apktool 反编译重建的口子。".format(
                len(old_host), len(host)
            ),
            file=sys.stderr,
        )
        return 1
    del dex_name

    patched = 0
    with zipfile.ZipFile(out_path, "w") as dst:
        for info in src.infolist():
            name = info.filename
            if name.startswith("META-INF/") and name.upper().endswith(SIGNATURE_SUFFIXES):
                print(f"- 丢弃旧签名：{name}")
                continue
            data = src.read(name)
            if name in dex_entries and old_host in data:
                data = patch_dex(data, old_host, host)
                patched += 1
                print(f"+ 已改域名并重算校验和：{name} ({len(data)} B)")
            new_info = zipfile.ZipInfo(name, date_time=info.date_time)
            new_info.compress_type = info.compress_type
            new_info.external_attr = info.external_attr
            new_info.create_system = info.create_system
            dst.writestr(new_info, data)
    src.close()

    if patched == 0:
        print("× 没有任何 dex 被修改，产物不可用", file=sys.stderr)
        return 1
    print(f"√ 完成：{out_path}（改了 {patched} 个 dex）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
