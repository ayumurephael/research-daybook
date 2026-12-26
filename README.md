# Research Daybook

运行在 Windows 本机的科研日程本。提供日程记录、通用 DeepSeek 助手、院系 GPU 状态、远程文件管理和组内集群监控，使用 Python、SQLite 和原生网页。

## 快速开始

克隆仓库后，在项目根目录打开 PowerShell。首次使用请先按下方步骤安装依赖。

- 双击 `run_daybook.bat`：后台启动服务并打开页面；重复启动会复用本项目的服务。
- 双击 `stop_daybook.bat`：停止服务。
- 页面地址：<http://127.0.0.1:8765>；智能助手：<http://127.0.0.1:8765/#agent>。

当前仅开放本机访问，无需前端构建、Node 服务或激活虚拟环境。

前台运行并查看日志：

```powershell
.\tools\start_daybook.ps1 -Foreground
```

后台日志位于 `.runtime/daybook.log` 与 `.runtime/daybook-error.log`。

## 安装与配置

以下命令在项目内创建独立的 Python 环境并安装依赖。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\setup_daybook.ps1
```

安装脚本只安装 `requirements.txt` 中的运行依赖。启动器会跳过 WindowsApps 的 Python 占位程序；可通过 `DAYBOOK_PYTHON` 指定真实解释器：

```powershell
$env:DAYBOOK_PYTHON = 'C:\path\to\python.exe'
.\tools\setup_daybook.ps1
```

### 本机配置

配置从环境变量及项目根目录 `.env.local` 读取；已有环境变量优先。`.env.example` 提供空白示例。已存在的 `.env.local` 可以继续使用。

```dotenv
DEEPSEEK_API_KEY=
DEEPSEEK_MODEL=deepseek-flash
DEEPSEEK_BASE_URL=https://api.deepseek.com
THU_IE_GPU_CONFIG=D:/path/to/THU_IE_GPU.md
# 可选：DAYBOOK_DB、DAYBOOK_PORT、GROUP_GPU_SSH_HOST 等，见 .env.example
```

交互式设置或更换 DeepSeek key：

```powershell
.\tools\setup_deepseek_key.ps1
```

该脚本保留其他本机配置，只更新 AI 字段并原子替换文件。修改配置后停止并重新启动服务。

## 日程本

支持待办、灵感、问题和科研日志，包含日期、优先级、状态、项目、标签、正文、提醒和资源引用。

- 任意页面点击“新记录”打开编辑器；快速记录使用独立提交入口。
- 草稿保存在当前浏览器，可在切换页面或刷新后继续编辑。
- 今日、日历、收件箱、待办、灵感、问题池、复盘和回收站提供不同查看方式。
- 列表每页展示 100 条，搜索和开放事项统计覆盖完整记录。
- 正文支持 Markdown 和本地数学渲染。
- 普通待办提醒和每日复盘在页面打开时检查。GPU 监控任务在服务运行期间检查。

## 通用智能助手

默认使用 `deepseek-flash`。可以讨论科研、编程、写作或日常问题，也能操作日程本和查询已配置的 GPU。未配置 key 时，快速解析、复盘和记录问答使用本地规则；通用模型对话需要有效的 DeepSeek key。

### 对话与操作

支持流式显示、思考模式、停止生成、复制回复、会话重命名、历史检索和草稿恢复。模型自动检索相关日程本正文及会话历史，GPU 按问题需要查询。

新建和普通单条修改直接执行；批量修改、归档和删除显示目标及字段差异，等待确认或取消。目标内容变动后需重新核对预览。

中断时保留已完成操作和已生成内容；刷新后恢复原请求状态，“继续完成”会先核对执行结果。每轮最多 8 次工具往返、32 次工具调用，达到预算时提示继续下一轮。

### 文件与图片

支持 PDF、DOCX、TXT、Markdown、CSV、XLSX，以及 PNG、JPEG、WebP、GIF、BMP。

| 限制 | 范围 |
|---|---|
| 单文件大小 | 20 MiB |
| 每条消息附件 | 8 个 |
| PDF | 500 页；每次图像读取最多 8 页，可分批继续 |
| 文本解析 | 500 万字符 |
| Excel | 30 万单元格 |

PDF 提取文字并按需渲染扫描页与图表；图片使用视觉输入。Word 读取正文和表格，Excel 读取单元格及公式文本，GIF 默认识别首帧。文件内容在提问或附件读取时发送给 DeepSeek；原始文件保存在本机 `data/uploads/`。

### 联网搜索

通过 DDGS 公共 Bing、Brave、DuckDuckGo 入口搜索，失败时依次尝试，成功结果缓存 5 分钟。无需新增账号或 key；搜索词会发送到搜索服务。

返回标题、链接和摘要，回答引用实际来源。公共入口可能限流或不可用，失败会明确提示；当前搜索不提供网页全文抓取。

## GPU 监控

### Group GPU

为同一集群设置本机 OpenSSH 别名，再在 `.env.local` 设置 `GROUP_GPU_SSH_HOST` 作为启动入口。可选的 `GROUP_GPU_SSH_ALIASES` 仅填写属于同一个人沙箱、使用同一身份密钥的入口，多个别名用英文逗号分隔，例如 `gpu,gpu-vpn`。Group GPU 监控和文件页可切换入口，切换对本机服务生效。可用 `GROUP_GPU_ACCOUNT` 指定预期的个人沙箱名，`GROUP_GPU_MODEL`、`GROUP_GPU_PARTITION` 和 `GROUP_GPU_MEMORY_GB` 补充设备信息。
服务启动后每 30 秒自动更新；无需另开终端或手动启动监控。中断后自动重连，过期采样明确标注。

密钥密码短语使用当前 Windows 用户的凭据管理器保存，不写入源码、`.env.local`、日程数据库或采样快照。
需要修改时，在 Group GPU 页打开“连接设置”；可更新凭据或移除已保存凭据。主机密钥继续使用已受信任的 OpenSSH 记录，未知或变化的指纹会拒绝连接。

通过只读 SFTP 检查个人环境版本、环境目录和已有 GPU 验证日志。验证卡片是历史记录，不会重新运行训练。
监控只查询 `gpus`、`jobs`、`disk`、`help`，并通过 SFTP 读取环境和采样文件，不申请 GPU。磁盘用量单独在后台统计，最多每 3 分钟重新查询一次。

- 共享模式显示各卡编号、已用与总显存、负载、调度器返回的使用者和自己的关联任务。显存按调度器原始 GB 展示，绿色为总量减去已用量的估算值。任务表中的 GPU 编号 `0` 表示第 0 张卡。
- “我可追加”来自当前账号的额度。多人可以共用显卡，额度不保证独占或显存充足。空闲表示本次采样无人使用、显存和负载读数均为零。可按编号、型号、使用者搜索，按显存或负载排序。
- 老版调度器只返回总量时，页面保留总量、配额、任务和趋势。失联时标明历史时间，不沿用旧的任务内逐卡采样。

#### 可选的任务内采样

在 Group GPU 页展开“任务内采样”，下载 `daybook_gpu_sample.py` 并手动上传至个人主目录。在已有 GPU 任务内运行 `python3 ~/daybook_gpu_sample.py --job-id p1003`，把 `p1003` 换成自己的运行中任务号。已有 `SLURM_JOB_ID` 时可省略参数。要求 Python 3.7+、CUDA 驱动和 `nvidia-smi`。使用 `--once` 单次采样，持续模式每 15 秒更新，按 Ctrl+C 结束。

脚本按 CUDA 当前可见设备的 UUID 查询显存、功耗、温度和可见进程，按任务覆盖 `~/.daybook-gpu/<任务号>.json`。网页只读取仍在运行的个人任务，超过 75 秒的样本会被忽略。脚本不自动上传、不启动训练、不提交任务。

### THU 工业工程系 GPU

沿用 `THU_IE_GPU_CONFIG` 中的账号和全部已配置端口。按本机配置表中的顺序查询所有入口。
从 `nvidia-smi` 读取型号、UUID、显存、GPU/显存利用率、温度、功耗、驱动、P-State 和计算进程。
扩展只读 XML 采样提供时钟、PCIe、风扇、MIG、ECC、VBIOS、序列号和时钟限制因素；不支持的字段显示“不可读取”。

主机可见信息包括 CPU 线程、系统负载、RAM、挂载盘容量、系统版本、内核和运行时间。
GPU 进程展示完整账号名、CPU、主机内存占比和运行时长，不读取完整命令行参数。显存条的柔红色表示已用，灰绿色表示可用，同时列出已用、总量和可用数值。

默认卡片视图按主机分组，也可切换紧凑表格。支持按型号、主机、用户或 PID 检索，以及按显存、负载、温度排序。
可导出当前已取得的 JSON 采样。主机指纹仍需核对，关键指标缺失不会被判定为空闲。

### 远程文件

从左侧栏目进入“远程文件”，通过顶部按钮切换 THU IE GPU 和 Group GPU。也可从任一监控页直接打开对应的文件工作区。切换前先保存文件，确认后会断开原终端。

Group GPU 使用个人密钥和实际 SFTP 登录目录。个人主目录支持浏览、搜索、上传、下载、编辑、回收站与登录终端。登录终端没有 GPU。与 `users` 同级的 `shared`（组内共享）和 `public`（成员共享）只允许浏览、搜索、预览和下载。未挂载或没有权限时会显示原因。只读区域不开放终端或写入操作。

集群需通过 SFTP 提供 `<集群根目录>/users/<个人账号>` 的个人登录目录。应用只从登录路径推导共享目录，未知路径不会作为个人目录开放。

在本机的 `.env.local` 中设置 `THU_IE_FILE_ACCOUNTS`，填写允许使用文件管理器与终端的账号，多个账号用英文逗号分隔。每个账号也须出现在院系 GPU 的本机配置中。留空时院系文件管理和终端关闭，Group GPU 仍可单独使用。

将院系配置保存在本机 `data/THU_IE_GPU.md`，或通过 `THU_IE_GPU_CONFIG` 指向私有文件。以下占位符展示识别的 Markdown 格式。

~~~markdown
服务器地址：`gpu.example.invalid`
默认登录目录：`/home/YOUR_ACCOUNT`
- 用户名：`YOUR_ACCOUNT`
- 密码：`YOUR_LOCAL_PASSWORD`

| 端口 | 主机 | 系统 | GPU | CPU / RAM |
| --- | --- | --- | --- | --- |
| 22 | example-node | Linux | GPU | — |
~~~

在“远程文件”中可以浏览目录、查看属性、编辑和保存文本；打开 Markdown 时，围栏内的代码按标记的语言高亮。

#### 院系 GPU 的主目录和数据盘

选择账号与 SSH 入口后，点击顶部“存储位置”中的**主目录**或**数据盘**。程序会检测实际登录目录、原配置中的账号目录和 `/data1/用户名`，相同路径只显示一次。数据盘依赖具体入口，不存在或无法访问时会标注原因。浏览器按账号和端口记住上次打开的位置。

- 同一页面中，各位置的文件标签、编辑草稿及远程回收站互相独立。刷新、关闭页面或重启前，请先用 `Ctrl + S` 保存远程文件。剪贴板不能跨根目录粘贴。
- 文件树与文件列表支持上下键、`Home` 和 `End`。在文件树中，按 `→` 展开或进入子项，按 `←` 折叠或回到父项。`Shift + F10` 打开操作菜单。
- 终端默认进入当前目录。切换位置或重新检测之前，如有正在使用的终端，页面会先询问是否断开。终端命令受服务器账号权限约束，文件管理器中的目录列表不会限制 Shell 可访问的路径。
- “彻底删除”会要求再次确认，操作成功后无法从远程回收站恢复。

#### 添加其他根目录

在项目的 `data/ie-file-roots.json` 中填写 JSON。这个本机文件可省略，默认使用 `{}`。以下示例为账号 `researcher` 在所有入口增加一个目录，并为端口 `2227` 单独增加另一个。

~~~json
{
  "researcher": {
    "*": ["/scratch/researcher"],
    "2227": ["/data2/researcher"]
  }
}
~~~

将账号、端口和路径替换为实际值。仅填写有权管理的真实绝对目录，不能使用 `/`、符号链接或包含 `..` 的路径。保存为 UTF-8，点击“存储位置”最右侧的“重新检测存储位置”，无需重启服务。若提示配置格式错误，请检查 JSON 或恢复为 `{}`。该文件不应包含密码，也不会提交到 Git。

### 界面、字体和交互

界面采用暖白底色、深绿选中态和衬线标题。字体随项目保存在 `static/vendor/`，无需安装系统字体或连接外部字体服务。中文字体按页面用到的字符分片加载。

| 场景 | 中文 | 英文及数字 |
| --- | --- | --- |
| 正文、导航、表格、输入框 | [Noto Sans SC](static/vendor/noto-sans-sc/OFL.txt) | [Source Sans 3](static/vendor/source-sans-3/LICENSE.md) |
| 标题与重点数字 | [Noto Serif SC](static/vendor/noto-serif-sc/LICENSE) | [Source Serif 4](static/vendor/source-serif-4/LICENSE.md) |
| 代码、文件名、终端 | Noto Sans SC | [JetBrains Mono](static/vendor/jetbrains-mono/OFL.txt) |

表中的链接指向对应的 SIL Open Font License 1.1。新增的字体文件来自 [Fontsource 的 Noto Sans SC](https://fontsource.org/fonts/noto-sans-sc)（`@fontsource-variable/noto-sans-sc` 5.3.2）和 Adobe 发布的 [Source Sans](https://github.com/adobe-fonts/source-sans/tree/release/WOFF2/VF)、[Source Serif](https://github.com/adobe-fonts/source-serif/tree/release/WOFF2/VAR)。重新分发时请保留各字体的版权与许可文件。

- “今日”展示当日进展和一周记录。点击日期切换当天内容，箭头切换周次，点击“今天”返回。`Alt + Q` 打开快速记录，`Ctrl + K` 定位搜索框。
- 侧栏可以拖动调宽或收起。长页支持返回顶部，助手会话可以回到最新消息。快捷提问追加到已有草稿，发送前仍可编辑。
- 下拉菜单支持方向键、`Home`、`End` 和 `Esc`。系统启用减少动态效果时，页面会简化过渡和滚动动画。

### 后台监控与通知

院系 GPU 条件监控保留暂停、恢复、取消和空闲通知。已移除旧校级入口、查询接口及相应工具，并停用其遗留监控任务；日程记录和历史对话保留。
应用更新前会备份源码和数据库，不覆盖本机 `.env.local` 或 SSH 私钥。

## 备份、导入和日历

设置页提供以下操作：

| 格式 | 用途与范围 |
|---|---|
| 完整 ZIP | 数据库一致快照、日程资源、助手原始上传及文件校验清单；用于完整迁移 |
| JSON v3 | 记录、偏好、事件、会话、消息、任务和操作审计；用于结构化合并交换 |
| ICS | 把待办截止时间导出为普通日历事件，可导入 Outlook、Google 或苹果日历 |

ZIP 恢复先预览并确认，随后自动保存恢复前备份并替换数据库；导入的活动任务暂停。聊天正在生成时需先停止。展开大小上限为 512 MiB。

JSON 导入先展示已有记录的差异，重复导入去重，并合并已有会话的新消息。JSON 不包含图片或上传原始文件，跨目录迁移请使用 ZIP。

ICS 使用标准 VEVENT、UTC/时区字段与 UID 去重；待办状态、标签和资源保存在扩展字段。已通过格式及往返检查，尚未向你的私人日历账户实际导入。

API key、GPU 密码和 SSH 私钥不进入数据导出。完整备份文件请妥善保存。

## 项目目录

```text
research-daybook/
├─ README.md                 使用、配置与目录说明
├─ app.py                    统一启动入口
├─ run_daybook.bat           后台启动并打开页面
├─ stop_daybook.bat          停止服务
├─ requirements.txt         Python 运行依赖
├─ .env.example             空白配置示例
├─ .env.local               本机配置
├─ daybook/
│  ├─ config.py             路径、环境与初始数据库结构
│  ├─ server.py             HTTP 路由和服务生命周期
│  ├─ db.py                 数据库连接及迁移
│  ├─ entries.py            日程记录、校验、偏好与统计
│  ├─ backup.py             JSON 合并和 ZIP 备份恢复
│  ├─ calendar_io.py        ICS 导入导出
│  ├─ notifications.py      Windows 通知
│  ├─ time_utils.py         共享日期时间工具
│  ├─ ai/                   模型、对话、工具、检索、附件、搜索
│  └─ monitors/             院系/组内监控、凭据、指纹与状态判定
├─ static/
│  ├─ index.html            页面入口
│  ├─ js/                   日程本、助手、GPU 与公共交互
│  ├─ css/                  按主题拆分的样式
│  └─ vendor/               本地字体、Markdown、数学库与许可
├─ tools/                   安装、启停、key 设置、自启管理脚本
├─ data/
│  ├─ daybook.sqlite3       正式数据库
│  ├─ ie-file-roots.json   可选的远程目录配置
│  ├─ assets/               日程本图片和资源
│  ├─ uploads/              助手原始上传
│  ├─ backups/              数据库、源码及恢复前备份
│  └─ ssh/known_hosts       项目已信任的院系主机记录
├─ .runtime/                服务日志与临时工作目录
└─ .venv/                   本机依赖环境
```

前端脚本和样式按 `static/index.html` 中的顺序加载。`static/css/fonts.css` 声明西文字体，`static/css/variables.css` 统一设置字体组合、色彩和间距，`interface.css` 统一主要页面，`ie_devices.css` 和 `ie_code.css` 补充设备和代码编辑视图。后端按日程数据、助手和监控划分，根目录入口供启动脚本使用。

此目录已按日常运行用途精简：移除测试用例、测试依赖清单、测试脚本、旧验收日志/截图和重复文档；有用说明汇总到本 README。正式数据、现有备份、运行依赖和本地第三方许可保留。

## 常见问题

- **服务无法启动**：查看 `.runtime/daybook-error.log`，确认端口未被其他程序占用；必要时运行前台模式查看错误。
- **Python 无法运行**：使用真实 Python 路径设置 `DAYBOOK_PYTHON`，重建 `.venv` 后再启动。
- **助手无法连接**：确认 key 和余额、本机网络/代理可用，配置变更后重启服务。
- **搜索暂不可用**：公共搜索可能限流，稍后重试。
- **院系 GPU 登录失败**：检查原资料路径、账号和主机指纹；以页面错误诊断为准。
- **迁移后附件缺失**：使用包含原始资源的完整 ZIP，而不是单独 JSON。

整理后的检查采用语法、模块导入、依赖与本机 HTTP 启动验证；项目中不再保留测试目录。组内自动连接使用本机密钥与 Windows 凭据管理器；连接情况以页面实际响应为准。
