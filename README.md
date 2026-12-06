# Research Daybook

运行在 Windows 本机的科研日程本。提供日程记录、通用 DeepSeek 助手、院系 GPU 状态和组内集群监控，使用 Python、SQLite 和原生网页。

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

在本机 OpenSSH 配置中设置集群别名，再在 `.env.local` 设置 `GROUP_GPU_SSH_HOST`。监控通过该别名读取卡数、个人配额、任务、磁盘和帮助信息。
服务启动后每 30 秒自动更新；无需另开终端或手动启动监控。中断后自动重连，过期采样明确标注。

密钥密码短语使用当前 Windows 用户的凭据管理器保存，不写入源码、`.env.local`、日程数据库或采样快照。
需要修改时，在 Group GPU 页打开“连接设置”；可更新凭据或移除已保存凭据。主机密钥继续使用已受信任的 OpenSSH 记录，未知或变化的指纹会拒绝连接。

通过只读 SFTP 检查个人环境版本、环境目录和已有 GPU 验证日志。验证卡片是历史记录，不会重新运行训练。
监控刷新只执行 `gpus`、`jobs`、`disk`、`help` 和读取固定环境元数据，不申请 GPU。逐卡实时利用率、显存、温度只在已有计算任务中可读。

### THU 工业工程系 GPU

沿用 `THU_IE_GPU_CONFIG` 中的账号和全部已配置端口。按本机配置表中的顺序查询所有入口。
从 `nvidia-smi` 读取型号、UUID、显存、GPU/显存利用率、温度、功耗、驱动、P-State 和计算进程。
扩展只读 XML 采样提供时钟、PCIe、风扇、MIG、ECC、VBIOS、序列号和时钟限制因素；不支持的字段显示“不可读取”。

主机可见信息包括 CPU 线程、系统负载、RAM、挂载盘容量、系统版本、内核和运行时间。
GPU 进程增加用户、CPU、主机内存占比和运行时长，不读取完整命令行参数。

默认卡片视图按主机分组，也可切换紧凑表格。支持按型号、主机、用户或 PID 检索，以及按显存、负载、温度排序。
可导出当前已取得的 JSON 采样。主机指纹仍需核对，关键指标缺失不会被判定为空闲。

### 远程文件

在本机的 `.env.local` 中设置 `THU_IE_FILE_ACCOUNTS`，填写允许使用文件管理器与终端的账号，多个账号用英文逗号分隔。每个账号也须出现在院系 GPU 的本机配置中。留空时文件管理器和终端关闭。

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

### 界面、字体和交互

英文与数字使用本机 Anthropic Serif，汉字使用 Noto Serif SC。代码、文件名和终端使用 JetBrains Mono。
静态面板悬停保持原位，仅改变细微边框和阴影；按钮和菜单的颜色变化使用统一缓动。
下拉菜单支持键盘方向键、Home/End、Escape 和当前选项标记，并根据可用空间向上或向下展开。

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
│  ├─ assets/               日程本图片和资源
│  ├─ uploads/              助手原始上传
│  ├─ backups/              数据库、源码及恢复前备份
│  └─ ssh/known_hosts       项目已信任的院系主机记录
├─ .runtime/                服务日志与临时工作目录
└─ .venv/                   本机依赖环境
```

前端脚本按 `index.html` 中的顺序加载，样式最后加载 `enhancements.css`。后端按日程数据、助手和监控划分，根目录入口供启动脚本使用。

此目录已按日常运行用途精简：移除测试用例、测试依赖清单、测试脚本、旧验收日志/截图和重复文档；有用说明汇总到本 README。正式数据、现有备份、运行依赖和本地第三方许可保留。

## 常见问题

- **服务无法启动**：查看 `.runtime/daybook-error.log`，确认端口未被其他程序占用；必要时运行前台模式查看错误。
- **Python 无法运行**：使用真实 Python 路径设置 `DAYBOOK_PYTHON`，重建 `.venv` 后再启动。
- **助手无法连接**：确认 key 和余额、本机网络/代理可用，配置变更后重启服务。
- **搜索暂不可用**：公共搜索可能限流，稍后重试。
- **院系 GPU 登录失败**：检查原资料路径、账号和主机指纹；以页面错误诊断为准。
- **迁移后附件缺失**：使用包含原始资源的完整 ZIP，而不是单独 JSON。

整理后的检查采用语法、模块导入、依赖与本机 HTTP 启动验证；项目中不再保留测试目录。组内自动连接使用本机密钥与 Windows 凭据管理器；连接情况以页面实际响应为准。
