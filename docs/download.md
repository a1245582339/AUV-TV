# 下载与安装桌面客户端

安装 **地道影视 · AUV** 电脑客户端后，**不用登录网站账号**，直接通过你自己的宽带加载视频，绑定夸克、UC、百度、阿里、123 云盘后可以流畅播放 4K 超清大片，在线电影和电视直播也同样支持。

---

## 第 1 步：打开下载页面

- **[前往下载最新版本 (Latest)](https://github.com/a1245582339/tvbox-web/releases/latest)**
- **[查看全部历史版本](https://github.com/a1245582339/tvbox-web/releases)**

> [!TIP]
> 下载页目前托管在 GitHub 上。如果点击链接后看到 404 或要求登录，请先登录已获得权限的 GitHub 账号后再打开。

---

## 第 2 步：10 秒判断该下哪个版本

点开最新版本的 **Assets（文件列表）**，按你的电脑系统直接下载对应的文件即可（其中 `版本号` 例如 `v1.1.2`）：

| 你的电脑 | 下载这个文件 | 说明 |
| :--- | :--- | :--- |
| **Windows 电脑**（Win 10 / Win 11，最推荐） | `AUV-<版本号>-Windows-64bit-Setup.exe` | **绝大多数 Windows 用户直接下这个**，双击一路点「下一步」即可 |
| **Windows 电脑**（备用格式） | `AUV-<版本号>-Windows-64bit-MSI.msi` | 如果 `.exe` 安装不了，可以换用这个标准安装包 |
| **苹果 Mac（新款 M1 / M2 / M3 / M4 芯片）** | `AUV-<版本号>-macOS-AppleSilicon-M1-M4.dmg` | 2020 年底以后买的苹果电脑基本都是 M 芯片 |
| **苹果 Mac（老款 Intel 芯片）** | `AUV-<版本号>-macOS-Intel.dmg` | 2020 年及之前买的苹果老款电脑 |
| **Linux 电脑（通用免安装）** | `AUV-<版本号>-Linux-64bit.AppImage` | 下载后勾选可执行权限即可直接打开 |
| **Linux 电脑（Ubuntu / Debian）** | `AUV-<版本号>-Linux-64bit-Ubuntu-Debian.deb` | Ubuntu、Debian 等系统双击安装 |

### 不知道苹果 Mac 是 M 芯片还是 Intel 芯片？5 秒看明白

1. 点击电脑屏幕最左上角的 **🍎 苹果图标**。
2. 点击 **「关于本机」**。
3. 找到 **「芯片」** 或 **「处理器」** 这一行：
   - 写着 **Apple M1 / M2 / M3 / M4** → 下载 `AUV-<版本号>-macOS-AppleSilicon-M1-M4.dmg`
   - 写着 **Intel** → 下载 `AUV-<版本号>-macOS-Intel.dmg`

---

## 第 3 步：安装时遇到系统拦截怎么办？

因为这是个人免费分享的客户端，没有花钱去苹果或微软商店做商业签名，首次打开时电脑系统可能会弹出安全提醒，照着下面做一次就能正常使用：

### Windows 提示「Windows 已保护你的电脑」

1. 在弹出的蓝色提示框里，点击左侧的 **「更多信息」**。
2. 再点击右下角出现的 **「仍要运行」**，按提示一路「下一步」就装好了。

### 苹果 Mac 提示「已损坏，无法打开」或「无法验证开发者」

1. 双击下载好的 `.dmg` 文件，先把 **AUV** 图标拖到旁边的 **「应用程序（Applications）」** 文件夹里。
2. 按键盘 `Command + 空格`，输入 **终端** 并按回车打开。
3. 复制下面这一整行，粘贴进终端里按回车（只需操作这一次，以后直接双击图标就能打开）：

```bash
xattr -cr /Applications/AUV.app
```

### Linux 双击 `.AppImage` 没反应

右键下载的文件 → **属性** → **权限** → 勾选「允许作为程序执行」即可；或者在终端运行：

```bash
chmod +x AUV-*-Linux-64bit.AppImage
./AUV-*-Linux-64bit.AppImage
```

---

装好后不知道怎么填片源？查看 **[新手 3 步上手](/guide/getting-started)**。

<!-- 在 docs/.vitepress/support.ts 中填入 BUY_ME_A_COFFEE_URL 即可一键开启下方支持卡片与顶部导航入口 -->
<SupportSection />
