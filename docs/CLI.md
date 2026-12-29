# Echo Companion CLI

安装目录中的 `echo-companion.cmd` 使用桌面版同一个后端、伙伴、权限和会话，不另建 Agent。安装包包含运行环境。`--data-dir PATH` 指向数据入口目录，也可设置 `ECHO_DATA_DIR`。

```powershell
.\echo-companion.cmd status --json
.\echo-companion.cmd doctor --json
.\echo-companion.cmd app start
.\echo-companion.cmd companions
.\echo-companion.cmd tasks
.\echo-companion.cmd chat --companion COMPANION_ID "检查当前计划" --stream-json
.\echo-companion.cmd task run review.policies TASK_ID --request-id RUN_ID --wait
```

已有脚本可继续使用 `roles`、`chat --role ID`。

### 应用访问

本机用户可直接运行 CLI。给其他应用接入时，在 **设置 → 高级设置 → 应用访问** 中添加应用，勾选需要的数据范围。密钥只显示一次，保存到调用程序自己的 `ECHO_CLI_KEY` 环境变量，勿写进命令行或系统全局环境。运行 `echo-companion.cmd commands --client --json` 检查可用命令，`update status --client --json` 核对实际连接的版本。显式 `--client` 在密钥缺失、过期或被撤销时直接失败。

新应用默认仅可查询版本和自己的可用命令。授权按应用生效，覆盖勾选类型的本机资料。外部应用不能运行更新、任意后台方法或永久删除操作。撤销阻止后续调用，不撤销已经执行的写入。桌面管理、用户 CLI 和应用凭据不可互换；这不是同一系统账户下任意本机程序的文件隔离。

Echo 启动的工作端使用进程期凭据，不需要手填密钥。首次使用后可在同一页面管理。命令能否在本机执行还取决于工作端的原生沙箱和审批。

`status`、`doctor` 区分 CLI、桌面和后端构建；应用未启动时仍显示数据位置和安装路径。`plugins`、`models`、`mcp`、`logs` 提供只读诊断，不返回凭据。

`chat` 默认等待完成，支持 `--conversation ID`、`--attach PATH`（可重复）和标准输入 `-`。附件沿用桌面通用附件层：图片上限 8 MB，文本上限 256 KB；不是知识库大文件导入。`--stream-json` 输出实际送达的聊天消息和最终执行结果；`--no-wait` 只返回受理回执，之后用 `chat-status REQUEST_ID` 查询。审批仍在桌面处理，CLI 不扩大权限。

`task run TYPE ID` 触发已有自动化任务。`--wait` 使用任务插件贡献的执行回执；不支持跟踪的任务明确返回 `tracking: false`，受理不等同于完成。用固定的 `--request-id` 核对同一次提交，避免重复触发。

```powershell
.\echo-companion.cmd jobs list --json
.\echo-companion.cmd jobs show PROVIDER/JOB_ID
.\echo-companion.cmd jobs watch PROVIDER/JOB_ID --stream-json
.\echo-companion.cmd jobs pause PROVIDER/JOB_ID
.\echo-companion.cmd jobs resume PROVIDER/JOB_ID
```

任务列表投影现有会话、导入、记忆整理和索引任务，没有第二套调度器。暂停、续跑、取消只在来源插件声明支持时可用；卸载插件会撤销对应控制接口。`commands` 列出插件注册的额外命令，`command ID --input FILE` 调用其受权限约束的公开操作。

```powershell
.\echo-companion.cmd knowledge vaults
.\echo-companion.cmd knowledge import "D:\Materials\lecture.mp4" --vault LIBRARY_ID --folder Courses
.\echo-companion.cmd knowledge search "检索内容" --vault LIBRARY_ID --strategy hybrid
.\echo-companion.cmd knowledge inspect ENTRY_ID --vault LIBRARY_ID
.\echo-companion.cmd knowledge pipeline show
.\echo-companion.cmd knowledge migrate plan --vault LIBRARY_ID
.\echo-companion.cmd knowledge migrate apply PLAN_ID --confirm --request-id MIGRATION_ID
.\echo-companion.cmd knowledge migrate status
```

`pipeline save --input FILE` 保存统一入库配置，不自动重跑全库。`migrate plan` 默认复用已有正文、转录和附件；加 `--reparse` 才检查需要更新的解析设置。迁移可 `pause`、`resume ID`；`rollback ID` 恢复索引绑定，不回退正文编辑。发生版本冲突时保留旧索引，重新预览后再执行。

```powershell
.\echo-companion.cmd update check
.\echo-companion.cmd update stage "D:\Downloads\Echo.echo-update"
.\echo-companion.cmd update apply
.\echo-companion.cmd app restart
```

`update check` 查询 GitHub Releases；`stage` 不带路径时下载已检查到的 GitHub 更新，带路径时暂存本地安装包。两种来源在桌面明确区分。`update status` 查看构建和回滚状态，`update rollback` 准备上一版程序。`apply` 提交更新请求后立即退出 CLI，避免锁住要替换的运行环境。

更新可全程通过 CLI 完成：先 `update stage PATH`，再 `update apply`，最后重新调用 `update status --json` 核对桌面/后端构建一致且 `journal.phase` 为 `complete`。`maintenance` 显示正在等待的安全点和未保存编辑；不会绕过这些阻塞。后端暂时离线时，`update status` 仍可读取安装版本和落盘的更新、回滚回执，并明确返回 `backend: unavailable`，不会将“已受理”误认为“安装成功”。

重启、退出和更新由桌面宿主执行。后端先暂停新任务，等待未保存编辑、推理和消息投递到达安全点；能安全暂停的导入和索引会保存进度，启动确认完成后续跑。`app cancel` 取消等待并恢复调度。等待超时会保留当前进程和数据，不直接强杀任务。

`--json` 输出单个 JSON；`--stream-json` 输出 JSONL。等待超时不会终止后台任务，错误回执保留请求编号。失败、取消、待核对状态返回非零退出码。

## 邮件附件

先用 `mail list` 或 `mail headers` 选邮件，再按清单里的 `part` 下载。请求编号用于识别同一次导出。附件只存到本机 Echo 数据目录下的 `exports/mail-files`，返回路径、文件数和去重数量，不向模型返回二进制正文。

```powershell
echo-companion mail attachments MESSAGE_ID --json
echo-companion mail download MESSAGE_ID 2 --confirm --request-id export-one --json
echo-companion mail download --input selection.json --confirm --request-id export-pdfs --json
```

批量选择文件的内容示例：`{"ids":["MESSAGE_A","MESSAGE_B"],"pdfOnly":true}`。同一账户每次最多选择 20 封邮件、80 个附件；单个文件上限 32 MiB，合计上限 64 MiB。按内容去重，同名不同内容自动编号。未选择 PDF 筛选时保留全部附件类型。正文过大不影响按分段取附件；不支持分段的邮件服务器只能使用原有小邮件阅读功能。

使用「应用访问」的调用方需要单独勾选「下载邮件附件」。使用「应用工具」的伙伴同样需要该工具及对应邮箱的访问权。已经下载的文件不会因撤销授权而删除。

## 知识页和应用操作

使用记录在本机的连接。查看命令行帮助或运行 commands --json 取得已启用模块的输入结构。
写操作可使用 --dry-run 仅校验输入结构，不保证并发版本和领域条件。需要确认的命令须显式提供 --confirm。重复提交时保留相同的 --request-id 和参数；未知执行需先核对。

    echo-companion knowledge list --vault local --json
    echo-companion knowledge read ID --vault local --limit 2000
    echo-companion knowledge move ID --revision 1 --vault local --folder Work --confirm --request-id example-1
    echo-companion knowledge archive ID --revision 2 --vault local --confirm
    echo-companion zotero browse --json
    echo-companion agenda list --json
    echo-companion backup status --json

邮件发送命令只将草稿提交到原有审批流程。归档与永久删除分离，删除必须在归档后进行。CLI 无权读取保存的 API 密钥。

使用 app serve 启动无图形界面的本机服务，数据目录与桌面一致；同一目录只能运行一个实例。使用 backup run --no-wait --confirm --request-id ID 提交备份；使用 request status ID 查看回执，断开时不要重发。

message targets --companion ID 列出接收方与修订号。message send --companion ID --input notice.json --request-id ID --confirm 只发送一次指定通知，输入必须包含 targetId、revision 和 text。绑定已更改或目标不可用时不会改发其他位置。邮件仍需审批。

knowledge coverage --vault ID 用于查看覆盖状态。knowledge index --vault ID --input selection.json --confirm 可用 filter.documentIds 指定范围。
