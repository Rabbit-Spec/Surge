<a href="https://ifdian.net/a/Rabbit-Spec"><img src="https://img.shields.io/badge/Support-爱发电-orange.svg?style=flat-square&logo=afdian" alt="Support on Afdian"></a> <a href="https://t.me/RabbitSpec"><img src="https://img.shields.io/badge/Telegram-我的频道-26A5E4.svg?style=flat-square&logo=telegram&logoColor=white" alt="Telegram Channel"></a> <a href="https://space.bilibili.com/7135720"><img src="https://img.shields.io/badge/Bilibili-汤圆__Lyric-FB7299.svg?style=flat-square&logo=bilibili&logoColor=white" alt="Bilibili 汤圆_Lyric"></a>
<h1 align="center">贴吧签到</h1>

<h4 align="center">百度贴吧每日自动签到</h4>

<p align="center">
<img src="https://raw.githubusercontent.com/Rabbit-Spec/Surge/Master/Module/Spec/Tieba_Checkin/img/1.PNG" width="300"></img>
</p>

## 功能
1.每日上午9:30自动签到，显示签到贴吧总数、成功数量、失败数量
2.针对签到失败的贴吧，进行10次，每次间隔2秒的重试，可以极大提高签到成功率。

## 注意事项
Surge在获取Cookie时，需要在MITM中设置h2=false，即关闭 MITM over HTTP/2，否则会提示获取Cookie出现异常。

需要用MITM over HTTP/2的话，建议在获取Cookie时临时关闭，获取成功后再开启，或者等待客户端修复。

## How to use
### 1. 安装环境
**需要有网络调试工具 Surge**<br>
最低支持版本 :<br>
>**AppStore 版 4.9.3 或更新版本**<br>
>**TestFlight 版 4.11.0 (2014) 或更新版本**

### 2. 模块安装链接
> **公开版 :** https://raw.githubusercontent.com/blackmatrix7/ios_rule_script/master/script/tieba/tieba_checkin.sgmodule<br>

### 3. 安装方式
打开 Surge -> 模块 -> 安装新模块... -> 复制粘贴上方的安装链接 -> 完成!
#### 需要开启MitM并信任证书，需要开启脚本

### 4. 更新模块方式
**请按照以下步骤更新**<br>
#### 更新模块本身 : 
>Surge -> 模块 -> 找到本模块 -> 左滑后点击更新<br>
#### 更新外部资源 : 
>点击首页最上方打开 Profile 页面 -> 更新外部资源 <br>

**两次更新之间建议 _ 间隔 5 分钟以上_，否则又几率页面缓存文档尚未更新导致更新失败<br>

#### 若贴吧签到模块失效可以联系作者
- [@blackmatrix7](https://github.com/blackmatrix7)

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