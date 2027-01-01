# Research Daybook · 科研日程本

一款运行在 Windows 本机的科研日程本。把实验结果、待办和未解问题记在一起，关联论文、实验目录和 Git 提交。准备组会时，按项目回看一周进展，找到每个结论对应的实验。

**基础功能无需账号或 API Key。** DeepSeek 智能助手、GPU 监控和远程文件可按需配置。

[快速开始](#快速开始) · [日常使用](#日常使用) · [按需配置](#按需配置) · [备份与迁移](#备份与迁移) · [常见问题](#常见问题)

![科研日程本的今日页，展示一周记录、今日进展和三项待办](.github/assets/today.png)

*「今日」页面，截图中的科研记录均为示例。*

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 记下实验结果、灵感和未解问题 | 在「今日」快速记录，按项目或标签搜索，到「复盘」查看进展 |
| 阅读论文、分析表格、安排下一步 | 在「智能助手」上传文件，结合历史记录提问，或让助手创建待办 |
| 找一张适合跑实验的卡 | 在「THU 工业工程系 GPU」查看进程与可用显存，在「Group GPU」查看个人配额和任务 |
| 查看远程实验结果 | 单击「远程文件」中的图片、PDF、表格、Word、Markdown 或 Jupyter 笔记本，直接在标签页预览 |
| 排查训练问题 | 在「远程文件」查看日志、编辑脚本或打开 SSH 终端 |

## 快速开始

需要 Windows、**Python 3.10 或更高版本**（含 SQLite）和浏览器。首次安装需要联网下载 Python 依赖。

1. [下载项目 ZIP](https://github.com/ayumurephael/research-daybook/archive/refs/heads/main.zip) 并解压到准备长期使用的目录。也可以用 Git 克隆本仓库。
2. 在包含 `README.md` 和 `tools` 的目录打开 PowerShell，依次执行下面两条命令。第一条创建虚拟环境并安装依赖，第二条创建桌面和开始菜单快捷方式。

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\setup_daybook.ps1
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\daybook_shortcuts.ps1
   ```

3. 双击桌面上的 **科研日程本**。默认浏览器会打开 [本机首页](http://127.0.0.1:8765/)，任务栏托盘出现书本图标。安装窗口可以关闭，以后直接点图标启动。

**试着记下第一条待办**　在「今日」按 `Alt + Q`，输入「核对消融实验，更新主结果表」，换行补充实验条件，选择「待办」。回到正文框按 `Ctrl + Enter` 保存，就能在「聚焦任务」看到它。按 `Ctrl + K` 搜索「消融」可以找回这条记录。

## 日常使用

**打开与退出**　关闭浏览器标签页后，日程本仍在托盘运行。再次点击快捷方式会复用当前服务。要完全退出，先保存远程文件、结束网页终端中的工作，等待助手回复完成，再右键托盘图标选择「退出日程本」。默认不随 Windows 登录启动，服务关闭后书签无法将它唤醒。

**提醒与后台任务**　在「设置 → 常用偏好」中开启浏览器通知，给待办单独填写「提醒时间」。只填「截止时间」不会触发提醒。

| 功能 | 运行条件 |
| --- | --- |
| 待办提醒、每日复盘提示 | 保持日程本网页打开 |
| 院系 GPU 页面自动刷新和空闲提醒 | 打开院系监控页并保持可见，在「监控设置」中开启相应选项 |
| 助手创建的院系 GPU 条件监控、已配置的 Group GPU 轮询 | 本机服务运行且服务器可达，关闭标签页后仍可继续 |

<details>
<summary><strong>记录、搜索与复盘</strong> · 快捷键、草稿和研究资料</summary>

| 操作 | 用法 |
| --- | --- |
| 选择记录日期 | 在「今日」点击「一周记录」里的日期，用左右箭头切换周次 |
| `Alt + Q` | 在今日、收件箱、待办、灵感或问题池打开快速记录。首行前 80 个字符用作标题 |
| `Alt + N` | 打开完整编辑器。远程文件页或已有弹窗时不生效 |
| `Ctrl + K` | 按当前页面搜索记录、会话标题、GPU 或远程文件。中文输入完成选词后再更新结果 |
| `Esc` | 在搜索框中清空关键词，在专注写作中返回普通编辑 |
| `Enter` / `Shift + Enter` | 在助手中发送消息或换行，在文件查找框中跳到下一处或上一处 |

- 快速记录可展开「项目、标签与时间」。完整编辑器支持 Markdown、公式、粘贴图片和专注写作，还能关联文件、实验目录、Git 提交和实验追踪链接。资源引用只记录路径或链接，关联的外部文件需单独保存。
- 快速记录正文和助手输入草稿保存在当前浏览器。已有记录修改后请点「保存」。切换浏览器或端口前，请先保存草稿。
- 搜索覆盖标题、正文、标签、项目和资源引用。归档后可从「回收站」恢复，彻底删除无法撤销。
- 「复盘」展示近 30 天趋势。选择今天、近 7 天、近 14 天或近 30 天，再点「生成复盘」。

</details>

## 按需配置

日程本仅允许本机访问，默认将记录保存在 `data/daybook.sqlite3`。配置示例见 [.env.example](.env.example)。需要修改时，在项目根目录新建或编辑 `.env.local`，已有环境变量优先。修改后请**从托盘完全退出再启动**，刷新网页不会重读配置。

<details>
<summary><strong>DeepSeek 智能助手</strong> · API Key、附件、联网搜索与操作确认</summary>

在项目根目录运行下列命令，按提示输入自己的 API Key。重启后在「设置 → AI 与智能助手」检查当前模型与配置状态。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\setup_deepseek_key.ps1
```

脚本会将 `DEEPSEEK_API_KEY` 写入本机 `.env.local`，同时将 `DEEPSEEK_MODEL` 和 `DEEPSEEK_BASE_URL` 设为 `deepseek-flash` 和 `https://api.deepseek.com`。脚本保留其他本机配置。如果用过自定义模型或接口地址，请复核这两项。没有 Key 时，快速记录的「AI 解析」和复盘可使用本地规则，助手也能识别简单的院系 GPU 监控指令。

可以试试下面两种提问。

> 把本周“视觉检索”项目的记录整理成组会提纲，分出已完成、待验证和下一步。
>
> 对照附件第 4 页的表格，说明作者怎样设置基线，再创建一条明天复现实验的待办。

- **对话**　支持流式回复、思考模式、停止生成、重命名及历史会话搜索。一次回答最多与工具交互 8 轮，累计调用 32 次。中断后可点击「继续完成」。
- **操作确认**　新建记录和普通单条修改通常会直接执行。批量修改、归档、删除及清空回收站会先显示预览，确认后才执行。若目标记录已变更，请重新核对。
- **附件**　可拖入对话框。每条消息最多 8 个文件，每份不超过 20 MiB。支持 PDF、DOCX、TXT、Markdown、CSV、XLSX、PNG、JPEG、WebP、GIF 和 BMP。PDF 最多 500 页，每次可读取最多 8 页图像。文本解析上限为 500 万字符。Word 读取正文和表格，Excel 读取单元格和公式文本，最多 30 万个单元格。动图读取首帧。
- **联网搜索**　通过 DDGS 依次尝试 Bing、Brave 和 DuckDuckGo，返回标题、链接和摘要，成功结果缓存 5 分钟。无需额外搜索 Key，公共入口可能限流，搜索工具不抓取网页全文。

**发送前请检查资料范围**　使用模型时，提问、相关日程正文、当前页面信息、跨会话检索片段、按需查询的 GPU 信息及附件内容可能发送到所配置的模型服务。PDF 首次提问会附带首页图像，后续可按需读取图表或扫描页。原始附件存放在 `data/uploads/`。联网搜索会将关键词发送给搜索服务。

</details>

<details>
<summary><strong>THU 工业工程系 GPU</strong> · 服务器、主机指纹、空闲提醒与文件权限</summary>

适用于获准通过 SSH 登录、能运行 `nvidia-smi` 的院系服务器。监控按本机配置列出的端口查询。只查看 GPU 时，无需开放文件管理权限。

1. 新建 `data/THU_IE_GPU.md`，或在 `.env.local` 用 `THU_IE_GPU_CONFIG` 指向已有的私有 Markdown 文件。
2. 按下例替换地址、用户名、密码、主目录和端口。保留中文全角冒号、反引号和五列表格。多台主机可按端口增加表格行。

   ```markdown
   服务器地址：`gpu.example.invalid`
   默认登录目录：`/home/researcher`
   - 用户名：`researcher`
   - 密码：`YOUR_LOCAL_PASSWORD`

   | 端口 | 主机 | 系统 | GPU | CPU / RAM |
   | --- | --- | --- | --- | --- |
   | 22 | example-node | Linux | GPU | — |
   ```

3. 重启日程本，在「THU 工业工程系 GPU」查看首次连接提示。通过管理员提供的可信渠道核对每个入口的主机指纹，匹配后点击「已核对，信任此指纹」。应用将确认记录保存在 `data/ssh/known_hosts`。指纹变化时请先查明原因。
4. 如需访问远程文件或终端，在 `.env.local` 加入 `THU_IE_FILE_ACCOUNTS=researcher` 并重启。多个账号用英文逗号分隔，且必须出现在上面的配置文件中。留空会关闭院系文件与终端入口。

**看懂显存条**　柔红色为已用，灰绿色为可用。展开设备可看进程、完整用户名、显存、CPU、主机内存占比和运行时长。支持按主机、型号、用户名、程序或 PID 搜索，按显存、负载或温度排序，也可调整列表密度。点击「设备参数」查看温度、功耗、驱动等可用信息。缺少关键读数时不会将设备判为空闲。

**后台空闲提醒**　向助手发送「监控端口 22 的 GPU，每 30 秒检查一次，空闲时提醒我」。请将 `22` 换成实际端口。在助手中可以暂停、恢复或取消任务。页面里的「空闲提醒」只随当前监控页刷新。

配置文件内含明文密码，请限制本机访问权限，勿提交到 Git。导出采样可能包含主机、账号、进程和任务信息，分享前请检查并脱敏。

</details>

<details>
<summary><strong>Group GPU</strong> · 组内集群、SSH 入口、个人配额与任务内采样</summary>

此入口适配提供 `gpus`、`jobs`、`help` 和 `disk` 查询命令的组内调度环境。普通 Linux 主机仅有 SSH 登录权限时，无法提供这些调度数据。

1. 在 Windows OpenSSH 中配置能直达集群的别名和 `IdentityFile`，通过可信渠道核对服务器主机指纹，将信任记录保存在本机 `known_hosts`。校外入口如需 VPN，请先连接。
2. 在 `.env.local` 中设置默认入口。以下示例假设 `gpu` 与 `gpu-vpn` 使用同一把密钥，访问同一集群中的同一份个人文件。只有一个入口时可省略第二行。

   ```dotenv
   GROUP_GPU_SSH_HOST=gpu
   GROUP_GPU_SSH_ALIASES=gpu,gpu-vpn
   ```

3. 重启日程本，在「Group GPU → 连接设置」输入密钥密码短语。默认勾选保存到当前用户的 Windows 凭据管理器，可取消勾选或移除已保存凭据。监控页与文件页共享当前入口，重启后回到默认入口。

| 可选配置 | 何时填写 |
| --- | --- |
| `GROUP_GPU_SSH_PATH` | 需要指定本机 OpenSSH 可执行文件时，默认使用 `ssh` |
| `GROUP_GPU_IDENTITY_FILE` | 要覆盖别名选择的私钥文件时 |
| `GROUP_GPU_KEY_FINGERPRINT` | 没有配套 `.pub` 文件时，提供自己的 SSH 公钥 SHA256 指纹。服务器主机指纹需另行核对 |
| `GROUP_GPU_ACCOUNT` | 要核对 `users/` 下的个人目录名时 |
| `GROUP_GPU_MODEL`、`GROUP_GPU_PARTITION`、`GROUP_GPU_MEMORY_GB` | 需要补充型号、分区与单卡容量时 |

**读数和配额**　服务每轮查询结束后等待 30 秒再更新。共享模式展示逐卡已用显存、负载、使用者和关联任务。任务表里的 GPU 编号 `0` 指第 0 张卡。可用显存按总量减已用量估算。「我可追加」表示账号剩余额度，仍需检查显存和其他使用者。旧版调度器如果只提供汇总，页面就只展示可取得的信息。断线时请核对历史快照时间。磁盘用量单独查询，环境验证记录来自已有日志。

**可选的任务内采样**　如需任务可见的进程、温度和功耗，在「任务内采样」下载 [采样脚本](static/tools/daybook_gpu_sample.py)，通过远程文件上传到个人主目录。进入**已分配 GPU 的运行中任务**，将下例里的 `p1003` 替换为自己的任务号。

```bash
python3 ~/daybook_gpu_sample.py --job-id p1003
```

任务环境需要 Python 3、CUDA 驱动和 `nvidia-smi`。设置了 `SLURM_JOB_ID` 时可省略 `--job-id`。默认每 15 秒写入一次 `~/.daybook-gpu/<任务号>.json`，加 `--once` 单次采样，按 `Ctrl + C` 停止。日程本只读取运行中的个人任务，忽略超过 75 秒的样本。脚本不会申请 GPU 或提交训练任务。

</details>

<details>
<summary><strong>远程文件与终端</strong> · 多格式预览、文件编辑、存储位置与权限</summary>

从「远程文件」顶部切换集群，或从监控页进入对应工作区。院系入口可在「存储位置」切换目录。写入、删除和终端操作会直接作用于服务器，请先核对当前账号与路径。

| 位置 | 文件操作 | 删除与终端 |
| --- | --- | --- |
| 院系主目录、数据盘及扩展目录 | 按账号权限浏览、搜索、传输和编辑 | 提供终端。右键「彻底删除」不可恢复 |
| Group GPU 个人主目录 | 按账号权限管理文件 | 可移到回收站，也可彻底删除。登录终端本身没有 GPU |
| Group GPU 的 `shared` 和 `public` | 只读浏览、搜索、预览和下载 | 不提供写入、删除或终端 |

**单击文件即可预览**　从左侧文件树或右侧列表打开文件。预览在当前工作区的标签页中显示，不写回服务器，也不会把文件传给智能助手。点击「下载文件」获取原件。院系和 Group GPU 共用一套预览功能，`shared` 和 `public` 仍为只读。

| 文件 | 可以怎样查看 |
| --- | --- |
| PNG、JPEG、GIF、WebP、SVG、BMP、TIFF、ICO | 放大、缩小、拖动，适应窗口或宽度。点缩放百分比恢复原始大小。多页 TIFF 只显示首页 |
| PDF | 按页显示，点箭头翻页或输入页码跳转。聚焦页面后也可按 `←` / `→` |
| CSV、TSV | 显示行号和列标，支持引号内的分隔符和跨行内容。最多 500 行、60 列 |
| Excel `.xlsx` | 点表格上方的标签切换前 8 张可见工作表。每张最多 300 行、40 列。显示公式文本，不重新计算 |
| Word `.docx` | 查看标题、正文和表格，不还原分页、插图与复杂排版 |
| Markdown、Jupyter `.ipynb` | 阅读排版后的文档和笔记本已保存的代码、文本输出、报错及 PNG / JPEG 图片。仅支持笔记本格式第 4 版，最多 200 个单元、100 项输出。不运行代码或加载外链 |
| 文本和源码 | UTF-8 沿用原编辑器。GBK / GB18030 和带 BOM 的 UTF-16、UTF-32 自动识别后只读打开 |

**大图打开时**　鼠标在 PNG、JPEG 或 WebP 文件名上停留约 0.2 秒后，页面会预读最多 64 KiB。移开即取消，同一时间只保留一份预读。直接点击也能打开。关闭文件标签可取消加载。

- 院系入口打开至少 384 KiB 的图片时，日程本通过 SSH 调用服务器已有的 Python 3 和 Pillow，在内存中只读生成一张最长边 960 像素的 JPEG 缩略图。无需安装软件或分配 GPU。若服务器不支持，自动读取原图。Group GPU 只用 SFTP。
- 显示「缩略图」时可以缩放和拖动。进度按已接收的原图字节计算。原图通过校验并解码后自动替换缩略图。需要判读颜色、透明区域或精细标注时，请等状态栏显示原图尺寸。
- 预览较大的 CSV / TSV 时，如果前 64 KiB 已包含 500 个完整的简单记录，先显示这部分。点击「源文件」后再按文本大小限制读取。编辑和保存不会使用截断的预览内容。

**预览与编辑**　Markdown、CSV、TSV 和小型笔记本可在「预览」与「源文件」之间切换，草稿会保留。SVG 修改后先保存，再预览。只有可写目录下不超过 1 MiB、换行格式一致的 UTF-8 源文件可以保存。`Ctrl + F` 查找，`Ctrl + S` 保存。切换视图不会自动保存。

**大小与兼容性**　图片、PDF、Office 和笔记本的单文件预览上限为 32 MiB。普通文本、Markdown 和 CSV / TSV 超过 1 MiB 时只读前 192 KiB。表格和文档另有内容与结构限制，截断时页面会提示。旧版 `.doc` / `.xls`、加密文件、超限或无法解析的文件可下载后查看。无需安装 Office。

**院系多目录**　日程本自动检测账号登录目录、配置目录和 `/data1/用户名`。数据盘是否挂载取决于所选 SSH 入口。可在本机 `data/ie-file-roots.json` 中按账号添加目录。下面的 `*` 对该账号的全部端口生效，`2222` 仅对指定端口生效。

```json
{
  "researcher": {
    "*": ["/scratch/researcher"],
    "2222": ["/data2/researcher"]
  }
}
```

仅填写有权限的真实绝对路径，不能使用 `/`、符号链接或含 `..` 的路径。保存为 UTF-8，点击「重新检测存储位置」。各位置的标签和编辑草稿独立，不能跨根目录粘贴。

**组内共享目录**　SFTP 登录目录须为 `<集群根目录>/users/<个人账号>`。应用从该路径推导与 `users` 同级的 `shared` 和 `public`，只显示权限允许的内容。监控可以通过系统 OpenSSH 查询，但文件、终端和任务采样需要在日程本内解锁密钥。

**文件导航**　方向键移动选择，`Home` 和 `End` 跳至首尾，`Shift + F10` 打开操作菜单。「添加目录到智能助手」把位置和账号等信息填入草稿，不会自动读取目录内容或发送消息。

**查找与保存**　当前目录筛选只匹配已加载项目。「在文件夹中搜索」可递归查找，内容搜索只检查不超过 128 KiB 的文件且有扫描上限。单次文件上传上限为 128 MiB。保存遇到冲突时先核对远端版本。

**终端**　切换入口、目录或关闭网页前，请保存文件并结束交互工作。服务最多同时保留 3 个网页终端，超过 180 秒未收到页面轮询的会话会被回收。长任务建议用集群调度器提交。Shell 按远端账号权限执行，文件管理器的目录列表不限制 Shell 可访问的路径。

</details>

## 备份与迁移

**更新或搬迁前，先在「设置 → 数据与备份」下载「完整 ZIP 备份」，并将它保存到项目目录以外。** 更新代码时不会自动备份。JSON 和 ICS 位于「导出与数据交换」。

| 格式 | 适合的操作 | 需要注意 |
| --- | --- | --- |
| 完整 ZIP | 恢复日程数据库、图片和助手原始附件 | 恢复会替换当前数据库。配置、浏览器草稿、远程文件及其本地操作历史不在备份中 |
| JSON v3 | 预览并合并记录、偏好、变更事件、会话与任务 | 不含原始图片和附件，无法单独用于完整迁移 |
| ICS 日历 | 将待办截止时间等作为事件导入 Outlook、Google 日历或 Apple 日历 | 导出**所有未归档记录**，包括正文和资源引用。分享前请检查内容 |

<details>
<summary><strong>恢复、升级和更换项目目录</strong> · 恢复限制、日历规则与快捷方式</summary>

- **恢复数据**　停止正在生成的对话，打开「设置 → 数据与备份 → 恢复备份与存储位置」，选择「恢复 ZIP 备份」。先核对预览。确认后，程序会在 `data/backups/` 保存恢复前的备份，再替换数据库、写入资源。恢复的监控任务保持暂停。
- **检查大小**　浏览器恢复时会将压缩包编码为 Base64，整个请求上限 128 MiB，因此 ZIP 需小于约 96 MiB。解压后最多 512 MiB、50,000 项。大备份请先验证能否预览，保留原数据直至核对成功。
- **更新或搬迁**　先备份，再退出托盘。原地更新时请保留 `data/` 和 `.env.local`，重新执行安装命令以更新依赖与快捷方式。换机后需单独配置 SSH、API Key 和 Windows 凭据。
- **日历交换**　在「导出与数据交换」中导入或导出 ICS。事件时间优先使用截止时间，其次为提醒时间，都没有时按记录日期生成全天事件。导入按 UID 新建或更新事件，不会持续同步，也不展开重复规则。

**更换项目目录时**，先在原目录执行以下命令移除旧快捷方式。在新目录重新安装后，如果使用的是空白数据库，再从 ZIP 恢复并核对附件。

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\tools\daybook_shortcuts.ps1 -Remove
```

日程、聊天记录和备份可能包含研究资料。请勿将 `data/`、`.env.local`、私钥、服务器配置或导出的个人文件提交到版本库。

</details>

## 常见问题

<details>
<summary><strong>找不到 Python、网页打不开，或想手动控制启动方式</strong></summary>

- **找不到解释器**　安装脚本会跳过 WindowsApps 占位程序。可在当前 PowerShell 中设置 `$env:DAYBOOK_PYTHON = 'C:\实际路径\python.exe'`，然后重新执行安装步骤。
- **网页打不开**　先点击快捷方式，再打开本机首页。若默认端口被占用，在 `.env.local` 设置 `DAYBOOK_PORT=8766` 并重启。`DAYBOOK_DB` 可指定数据库路径，图片和上传文件仍保存在项目的 `data/` 下。
- **找不到托盘图标**　检查任务栏的隐藏图标。也可双击 `run_daybook.bat` 启动，或双击 `stop_daybook.bat` 退出。日志位于 `.runtime/daybook.log` 和 `.runtime/daybook-error.log`。
- **需要诊断**　托盘退出后，在 PowerShell 运行 `.\run_daybook.bat -Foreground`，按 `Ctrl + C` 停止。只想启动托盘而不打开网页，可运行 `.\run_daybook.bat -NoBrowser`。
- **登录时自动启动**　仅在需要时运行 [register_startup_task.ps1](tools/register_startup_task.ps1)。要取消，运行 [unregister_startup_task.ps1](tools/unregister_startup_task.ps1)。若从旧版本升级后仍自动启动，请检查任务计划程序中的 `ResearchDaybook`。

</details>

<details>
<summary><strong>助手、GPU 或远程文件无法使用</strong></summary>

- **助手没有回复**　在「设置 → AI 与智能助手」确认已启用模型。核对 Key、配额、网络和代理。若只有搜索失败，公共搜索入口可能暂时限流。
- **院系面板有数据，文件页没有账号**　检查 `THU_IE_FILE_ACCOUNTS` 与 Markdown 中的用户名是否一致。修改后重启。看不到数据盘时，切换至实际挂载该目录的入口，再重新检测。
- **Group GPU 只显示历史数据**　检查网络或 VPN、默认别名和调度器命令。若监控可用但文件打不开，在「连接设置」检查密钥解锁状态、SFTP 权限及个人目录名。
- **迁移后图片或附件缺失**　确认使用完整 ZIP 恢复，并在「恢复备份与存储位置」检查当前数据库路径。

</details>

## 开发与维护

<details>
<summary><strong>项目结构</strong> · 源码入口、前端分组和本机数据</summary>

项目采用 Python、SQLite 和原生 HTML、CSS、JavaScript。修改前端后直接刷新页面，无需打包。

| 位置 | 内容 |
| --- | --- |
| [desktop.pyw](desktop.pyw) · [app.py](app.py) · [tools/](tools/) | Windows 托盘、前台入口、安装与启停 |
| [daybook/](daybook/) | HTTP 路由、记录、数据库、提醒、备份与日历 |
| [daybook/ai/](daybook/ai/) · [daybook/monitors/](daybook/monitors/) | 助手、上下文检索、附件、GPU、SFTP 和终端 |
| [static/index.html](static/index.html) | 页面入口，决定脚本及样式加载顺序 |
| [static/js/](static/js/) · [static/css/](static/css/) | `core` 公共组件、`workspace` 工作区、`assistant` 助手、`gpu` 监控、`files` 远程文件。日程脚本在 `js/daybook/`，共用工作区样式 |
| [static/images/](static/images/) · [static/tools/](static/tools/) · [static/vendor/](static/vendor/) | 插画与图标、可下载的任务采样脚本、离线依赖 |
| `data/` · `.runtime/` · `.venv/` | 本地数据与附件、运行日志与临时文件、Python 环境 |

[远程编辑器](static/js/files/ie_code_surface.js) 会按需加载 [语法高亮 Worker](static/js/files/ie_code_worker.js)。移动 [托盘图标](static/images/book.ico) 时请同步更新启动器和 [快捷方式脚本](tools/daybook_shortcuts.ps1)，再重新创建快捷方式。

</details>

## 许可

项目采用 [Apache License 2.0](LICENSE)。第三方组件与字体保留各自的[许可文件](static/vendor/)。

界面使用 [Noto Serif SC](static/vendor/noto-serif-sc/LICENSE) 和本机已有的 Anthropic Serif。项目不分发 Anthropic Serif，未安装时使用 [Source Serif 4](static/vendor/source-serif-4/LICENSE.md)。代码和终端使用 [JetBrains Mono](static/vendor/jetbrains-mono/OFL.txt) 与 [Noto Sans SC](static/vendor/noto-sans-sc/OFL.txt)。
