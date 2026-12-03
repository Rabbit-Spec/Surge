<a href="https://ifdian.net/a/Rabbit-Spec"><img src="https://img.shields.io/badge/Support-爱发电-orange.svg?style=flat-square&logo=afdian" alt="Support on Afdian"></a> <a href="https://t.me/RabbitSpec"><img src="https://img.shields.io/badge/Telegram-我的频道-26A5E4.svg?style=flat-square&logo=telegram&logoColor=white" alt="Telegram Channel"></a> <a href="https://space.bilibili.com/7135720"><img src="https://img.shields.io/badge/Bilibili-汤圆__Lyric-FB7299.svg?style=flat-square&logo=bilibili&logoColor=white" alt="Bilibili 汤圆_Lyric"></a>
<h1 align="center">Sub-Sync</h1>

<h4 align="center">同步单个机场的 Surge 节点列表与 DoH / Host 模块</h4>

<p align="center">
<img src="https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Module/Panel/Sub-Sync/img/Sub-Sync.PNG" width="300"></img>
</p>

## 功能
1. 拆分单个机场的 Surge 托管链接，输出节点列表（`/nodes.list`）与 DoH / Host 模块（`/module.sgmodule`），不覆盖主配置中的 `dns-server`、`[Proxy Group]` 与 `[Rule]`
2. 自动过滤内置策略与无效回环节点，重名节点自动编号，并透传 `Subscription-Userinfo` 流量及到期信息
3. 兼容机场订阅开关：上游返回非配置内容、空节点或提示节点时拦截返回 `502` 并保留本地缓存；`/module.sgmodule` 直连刷新失败时自动降级沿用旧缓存
4. 面板展示缓存状态、节点数量、DoH / Host 条目数、流量与到期信息及最后同步时间，支持手动点击刷新

## How to use
### 1. 安装环境
**需要支持模块参数（`#!arguments`）与面板功能的 Surge iOS / macOS**

### 2. 相关链接
> **主模块安装链接 :** `https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Module/Panel/Sub-Sync/Moore/Sub-Sync.sgmodule`<br>
> **DoH / Host 模块链接 :** `http://sub.sync/module.sgmodule`<br>
> **节点列表链接 :** `http://sub.sync/nodes.list`

### 3. 参数说明
| 参数名 | 默认值 | 说明 |
| --- | --- | --- |
| `url` | `none` | 机场 Surge 托管订阅链接（必填） |
| `doh` | `true` | 是否同步上游加密 DNS（`true` / `false`） |
| `merge_mode` | `override` | DoH 合并模式（`override` / `append` / `insert`） |

### 4. 安装与使用步骤
1. 打开 **Surge → 模块 → 通过 URL 安装**，粘贴主模块安装链接并填写参数（`url` 为必填项）
2. 启用主模块后，在需要引入节点的策略组中配置：`policy-path = http://sub.sync/nodes.list`
3. 如需同步上游加密 DNS 与 Host，在 **Surge → 模块 → 通过 URL 安装** 中添加 `http://sub.sync/module.sgmodule` 并启用
4. 如机场带有订阅开关：开启订阅开关 → 点击面板右上角刷新按钮同步缓存 → 在 Surge 中执行「更新外部资源」（60 秒内直接复用面板缓存，无需重复请求上游；如需跳过缓存强制直连拉取，可请求 `http://sub.sync/nodes.list?force=1`）

**两次更新之间建议间隔 5 分钟以上，否则可能因 GitHub Raw 缓存未刷新导致更新失败。**

## 作者
**Rabbit-Spec**

---

### 📢 Telegram 频道

想第一时间获取 Surge 配置、模块与分流规则的更新通知，欢迎订阅频道。  
👉 [点击加入 Telegram 频道](https://t.me/RabbitSpec)

### ☕ 赞助与支持

如果你觉得 **Rabbit-Spec** 的「Surge自用配置以及模块和脚本」项目对你有帮助，欢迎请我喝杯咖啡。  
👉 [点击前往爱发电支持我](https://ifdian.net/a/Rabbit-Spec)

---

## 我用的机场
**我用着好用不代表你用着也好用，如果想要入手的话，建议先买一个月体验一下。任何机场都有跑路的可能。**<br>
> **「Nexitally」:** [佩奇家主站，一家全线中转线路的高端机场，延迟低速度快。](https://nxonearth.com/signupbyemail.aspx?MemberCode=0b532ff85dda43e595fb1ae17843ae6d20211110231626) <br>

> **「肯の机」:** [三网优化高端直连机场，直连机场天花板，支持协议丰富。](https://kendeji.io/#/auth?invite=uuYIpWNi) <br>

> **「TAG」:** [目前共有90+个国家地区节点，覆盖范围目前是机场里最广的。](482469.l49.net) <br>
