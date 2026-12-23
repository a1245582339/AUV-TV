# Cloudflare 部署与管理员后台指南

本页面向站点管理员与自托管开发者，说明如何部署 **地道影视（AUV）** 在线网页版（含 Better Auth + Cloudflare D1 鉴权体系）、初始化管理员账号、分配指定网盘用户，以及触发 AUV 桌面客户端自动打包发布。

## 1. 部署网页版到 Cloudflare Pages

### 步骤 A：创建 D1 数据库并执行迁移

```bash
# 1. 创建 D1 数据库
npx wrangler d1 create tvbox-auth

# 2. 将输出的 database_id 填入 wrangler.toml 的 [[d1_databases]] 段中
# 3. 执行 Better Auth 与应用设置表迁移
npx wrangler d1 execute tvbox-auth --remote --file=migrations/0001_better_auth.sql
```

### 步骤 B：配置环境变量（Secrets）

在 Cloudflare Pages 项目控制台（**Settings → Environment Variables**）或通过 Wrangler CLI 配置：

| 变量名 | 是否必填 | 说明 |
| :--- | :--- | :--- |
| `BETTER_AUTH_SECRET` | **必填** | 32 位以上随机密钥（可用 `openssl rand -hex 32` 生成） |
| `VITE_APP_DOWNLOAD_URL` | 可选 | 构建期注入的默认桌面客户端下载链接（也可在管理员后台动态修改） |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | 可选 | 预置初始管理员账号；不填时，首次访问网站可在页面上点击「初始化管理员」创建 |
| `ALLOWED_NETDISK_EMAILS` | 可选 | 额外逗号分隔的网盘白名单邮箱（可选，推荐直接在后台管理） |

### 步骤 C：构建并发布

```bash
npm run build
npx wrangler pages deploy dist --project-name=tvbox-web --branch=main
```

## 2. 隐藏管理员入口与后台管理

管理员功能仅作为站长个人自测与管理后门，默认**不会**在顶栏或公开设置页中暴露任何登录或管理入口。

1. 进入隐藏管理入口（任选其一）：
   - 直接在浏览器访问你的站点 `/admin` 路径；
   - 或在 **设置 → 数据与关于 → 版本信息** 连续点击 **5 次** 自动跳转。
2. 首次部署访问 `/admin` 时，若数据库内用户数为 `0` 将展示一次性初始化表单；首个管理员创建后该接口自动永久锁定，且公开注册默认关闭。
3. 登录后即可在 `/admin` 内管理：
   - **新增指定用户**：填写昵称、邮箱、初始密码（至少 8 位），勾选「允许该账号在网页端使用网盘功能」并创建。
   - **动态开关权限**：在账号列表中可随时一键切换单个用户的「网盘：已开通 / 已关闭」、禁用/恢复账号或删除账号。
   - **配置客户端下载链接**：填写 GitHub Releases 或自定义对象存储的安装包地址并保存，访客端的「下载桌面客户端 App」按钮会立即生效。

## 3. 自动打包并发布桌面客户端（GitHub Actions）

仓库内置 `.github/workflows/release-desktop.yml`，支持全自动跨平台构建：
- **macOS Apple Silicon** (`aarch64-apple-darwin`)
- **macOS Intel** (`x86_64-apple-darwin`)
- **Windows x64** (`x86_64-pc-windows-msvc`)
- **Linux x64** (`x86_64-unknown-linux-gnu`)

触发发布方式（任选其一）：
1. **推送版本标签**（推荐）：
   ```bash
   git tag v1.2.0
   git push origin v1.2.0
   ```
2. **手动触发**：在 GitHub 仓库进入 **Actions → Release Desktop Client (Tauri v2) → Run workflow**，填入标签名即可自动构建并创建对应 GitHub Release。

## 4. 本地运行与文档站构建

```bash
# 启动网页版开发服务器（自动使用本地 .tvbox-auth.sqlite）
npm run dev

# 启动 VitePress 文档站本地预览
npm run docs:dev

# 构建文档站静态产物（输出至 docs/.vitepress/dist）
npm run docs:build
```
