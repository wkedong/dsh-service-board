# dsh-service-board

DeepSeek Harness 的服务看板插件：把当前 DSH Host 里跑着的后台任务、Agent 终端服务和右侧栏终端里手动起的服务，按工作区摊开给你看——状态、监听端口、PID、运行时长、探活结果，都能在一个面板里找到。

在 DSH `0.3.0-rc.3` 上开发和验证。没有第三方依赖，不需要构建，Host 与 Client 都是手写的 ESM / 懒加载模块。

## 界面

左侧栏面板列表里点 **服务**，主区域打开「服务看板」。

- 顶部是汇总：运行中、异常、孤儿进程、已结束；有「停止中」「检测中」时单独加卡，任务数量单独显示「无端口任务」。状态各算各的，不把停止中算进运行中，也不把检测中算成健康。
- 服务按工作区分组，顺序跟工作区注册表一致；找不到归属的放在最后的「未归属工作区」。
- 每行显示状态、名称、端口、PID、运行时长、探活延迟。只有本机回环地址、且 HTTP 探测已经拿到状态码的端口才渲染成可点的 `:5173` 链接（`http://`，新标签页打开）；HTTPS 端口和纯 TCP 协议只显示端口号，不猜协议。
- 展开一行看来源（后台任务 id / 终端来源：Agent 终端、还是右侧栏里谁打开的终端）、会话、工作区、进程、启动时间、端口绑定地址与探活细节、脱敏后的命令。后台任务还带「复制端口」和「停止任务」按钮；停止前在该行内二次确认，不用 `window.confirm`（桌面端原生模态会抢走输入框焦点，关掉后焦点不回 composer）。终端行的名称优先取占用端口的进程命令名（比如 `node vite.js`），终端自己的标题在详情里以「终端名」展示。
- 每个后台任务和终端行都能展开「输出」看运行日志：后台任务读 DSH 的任务输出环形缓冲（最多保留 256 KB），终端读终端自己的滚动缓冲（渲染后的屏幕文本，含右侧栏终端）。展开时自动加载，之后每 4 秒独立刷新一次（页面隐藏时暂停，可关掉「自动刷新」），跟 2 秒一次的快照轮询互不干扰；日志自动吸底，手动往上滚就暂停吸底，`ERROR`/`FATAL`/`Exception` 标红、`WARN` 标黄，还能「全屏」铺开日志。缓冲被覆盖或超出读取上限时会在日志顶部标注。
- `Esc` 逐级退出：先撤销停止确认，再退出日志全屏，最后收起所有展开的详情。
- 可以搜索名称、命令、端口、会话（完整 id 和界面显示的短 id 都能搜到）；可以在「全部 / 仅活跃」间切换；默认不显示没有监听端口的后台任务，勾选「显示无端口的后台任务」可以看到它们。
- 页头副标题的「采集于」是最近一次本机端口扫描的时间，不是每 2 秒一次的轮询时间；扫描失败而沿用旧数据时会标「上次成功采集」。复制、停止的反馈固定在视口底部的提示条里，滚动到列表底部也能看到。
- 界面文案目前只有中文。

状态由任务记录和端口实测合成：

| 显示 | 含义 |
|---|---|
| 运行中 | 任务在跑（或是运行中的 Agent 终端 / 右侧栏终端），至少一个端口 TCP 可达，且没有任何端口返回 HTTP 5xx |
| 运行中 · 无端口 | 后台任务在跑，但进程树里没有发现监听端口 |
| 停止中 | 任务收到了取消请求，还没收尾 |
| 检测中 | 任务在跑、端口已发现，但探活结果还没回来，或几个端口都还没有一个连上；中性状态，不计入运行中或异常 |
| 响应异常 | 端口可达，但 HTTP HEAD 返回 5xx |
| 端口不可达 | 所有已发现端口都连不上（可能是刚退出、扫描竞态） |
| 孤儿进程 | 任务记录已经结束，但它启动的子进程仍在监听端口 |
| 已结束 / 已停止 / 失败 | 任务的原始终态（列表里分别显示，汇总卡「已结束」把这三类合在一起） |

## 安装

要求 DSH 版本带 `ctx.webServer` 与 `ctx.jobs`（`dsh-jobs-local`），且 Web GUI 在运行。建议安装后在新的会话里看。

- 图形界面：**插件 → 添加插件 → 本地目录**，选本仓库目录。
- 也可以让 DSH 的 `plugin_manager` 执行 `install_bundle`，target 填本目录的绝对路径。
- 命令行（本地目录会被 `link:` 进 profile）：`dsh plugin --profile <profile> add "<绝对路径>"`，然后重载或重启该 profile。

本插件是 bundle，安装后不需要额外启用子插件。卸载或禁用后只移除看板和只读扫描，不会动任何任务或服务进程。

## 它怎么知道这些

| 数据 | 来源 |
|---|---|
| 任务生命周期、命令、所属会话 | `ctx.jobs`（对每个 live Agent 调 `jobs.list(agent.id)` 合并，再按 id 去重）；不传 caller 的 `jobs.list()` 只返回 unowned 任务 |
| Agent 终端 | `ctx.terminals.list(agent)`；快照里有 `pid`、`status`、`type`、`name`、`control` |
| 右侧栏交互终端 | `ctx.terminalController` 的运行时终端表（见下方「实现边界」）；读 `info` 与 PTY pid，只读，不创建、不附加、不写入任何终端 |
| 工作区归属 | 优先按会话：`ctx.workspaceRegistry.list()` 的 `sessionIds` 与 `getSessionHeaders()`（`parentSession` 让子会话继承父会话的工作区）；终端行再按终端 cwd 找最长前缀匹配的工作区路径（Windows 忽略大小写，非 Windows 区分大小写） |
| 监听端口与进程树 | 本机只读扫描：Windows 用 `netstat -ano -p TCP` + PowerShell `Get-CimInstance Win32_Process`；Linux 用 `ss -ltnpH` + `ps`；macOS 用 `lsof -nP -iTCP -sTCP:LISTEN` + `ps` |
| 健康 | Host 对「已归属」的端口做 TCP connect；对常见 HTTP 端口或命令行像 Web 服务的进程，再发一次 `HEAD /` |

### 端口归属规则

1. 先看终端（Agent 终端和右侧栏终端一起）：监听进程的 PID 是终端 `pid` 本身或它的后代，就归到该终端。终端优先级高于任务。
2. 再看后台任务：监听进程往上找祖先，某个祖先的命令行包含任务 `label`（整条启动命令）就归该任务；多行脚本逐行尝试；单 token 的短 label 要求独立 token 匹配，不会把 `vite` 匹配到 `vite.exe`。Windows 上还会用进程启动时间卡窗口：不能早于任务开始前 5 秒，已结束的任务只能匹配在结束前启动的进程（这是为了防止把更早的同名旧进程算进来）。Linux/macOS 的 `ps` 输出没有可靠的启动时间，这个窗口不生效。
3. 再按工作区路径兜底：前两条都没认领的监听进程——典型是用 `Start-Process`、`nohup` 或会立即退出的启动器拉起、进程已经孤儿化、祖先链断掉的服务——如果它的命令行（命令行引用 JVM `@argfile` 时连同 argfile 内容）里出现某个已注册工作区的路径，就归到该工作区，作为一条「本机进程」行。这类行没有会话、没有任务、没有日志，也不能在看板里停止。路径必须落在路径边界上（后面是分隔符、引号、分号、空格或结尾），`java-app-extra` 不会算进 `java-app`；多个工作区是彼此的父目录时，最长的那个优先。
4. 一个监听 socket 只归一个所有者；一个任务可以有多个端口（比如 Vite 的页面端口和 HMR 端口）。
5. 端口号为 0、由系统分配的端口不在这里推断，必须由服务自己报告。
6. `pty-send` 类型的任务只是向持久终端后台送了一段输入，不代表服务进程，看板里跳过。

健康检查的地址取自监听地址：`0.0.0.0` 走 `127.0.0.1`，`::` 走 `::1`，具体地址按原样。HTTP HEAD 只在进程名/命令行命中常见 Web 服务特征，或端口属于常见 Web 端口时才发；非 HTTP 协议只报 TCP 可达，不会把「TCP 通但没有 HTTP 响应」当异常。快照里的 `url` 只有在本机回环地址且探测确实拿到 HTTP 状态码时才非空。不做 TLS 握手，所以 HTTPS 服务通常只有 TCP 结果、没有链接。

### 扫描节奏

- 有运行中的任务或终端（含右侧栏终端）时，每 `scanIntervalMs`（默认 4000ms）扫一次；空闲时每 `idleScanIntervalMs`（默认 15000ms）一次。
- 浏览器每 2 秒拉一次快照；页面隐藏时暂停。点「刷新」会强制重扫一次（`?fresh=1`）。
- 一次扫描失败不会抹掉上一份好数据：会保留旧端口表并在面板顶部显示「采集警告」和「可能不是最新」。
- 探活结果缓存 5 秒；缓存 60 秒未访问的条目会被清掉。
- 所有定时器都 `unref()` 并在插件卸载时清理；探活进行中若插件已停止，不再写入结果。

## 实现边界

这些是当前 DSH 契约和「零核心改动」路线下的真实限制，不是开关没打开：

- **只看得到当前 Host 进程启动的东西。** `dsh-jobs-local` 的记录在进程内存里；同一个机器上另一个 DSH 进程（比如 `dsh --profile acp`）启动的服务不会出现。Host 重启后看板从头收集，历史任务不保留。
- **后台任务自动发现端口依赖命令行匹配，不是按 PID。** `JobView` 里没有 PID、cwd、执行主机，DSH 的 bash / pwsh 工具起后台进程时也没有把 PID 交给注册表。所以任务是靠「监听进程的祖先进程命令行里出现了任务的 label」认领的。绝大多数 shell 包装的场景能命中；如果启动器改写了命令行、进程重新拉起自己并丢了原命令行、或者 label 被转义得面目全非，就会漏。漏掉的任务仍然显示为「无端口的后台任务」，只是不显示端口。要根治，需要在 DSH 的 job 契约里加 `placement: { hostId, pid, cwd }`，由 producer 启动后回填；这是本插件后续最想推动的上游改动。
- **Agent 终端按 PID 树归属，这条是确定的。** `ctx.terminals` 覆盖 live Agent 的终端。
- **右侧栏交互终端已纳入，但依赖运行时私有结构。** 这些终端由 `ctx.terminalController` 管理，其公开的 `list(sessionId)`（`WebTerminalInfo`）不带 pid，pid 要从控制器为 Host 生命周期保留的终端对象上读（`owners` → `terminals` → `info` / PTY handle）。这是 `@deepseek-ai/dsh-api-terminal-controller` 0.3.x 的运行时字段，不是公开契约；DSH 升级若改了结构，采集器会在扫描错误里给出一条中文诊断并跳过，看板的其余部分照常工作。在 Windows 上 node-pty 的 handle 会把连接前的 pid（0）冻结住，插件会退而读取真实 PTY 终端对象上的 pid（在 `0.3.0-rc.3` 上实测有效）。只收录 `state === 'running'` 且拿到正数 pid 的终端：关闭的终端不显示；终端行同样只做观察。
- **只扫本机。** 通过 SSH / exec host 在远端启动的任务可以显示为任务行，但端口、PID、探活都发现不了（结果就是无端口、看不到进程）。看板不提供隧道。
- **脱离进程树、且命令行里又没有工作区路径的进程发现不了。** 用「工作区路径兜底」（见端口归属规则第 3 条）能抓到启动器已退出、进程孤儿化、但命令行或 `@argfile` 里带着工作区路径的服务（例如 `Start-Process` 拉起的 Spring Boot 应用）。命令行里既没有工作区路径、argfile 也不含的路径（比如纯 `postgres -D C:\data`）、PM2 守护进程、Docker 容器、WSL、tmux 会话里起的服务，仍然只能靠显式声明（见下）。
- **孤儿进程条目只在任务记录还在时存在。** 任务结束但子进程仍在监听 → 显示「孤儿进程」。如果 owner 会话随后被关闭，DSH 会把任务记录从内存删掉，这个条目也就一起消失，哪怕子进程还活着。
- **健康探测只对 HTTP 有意义。** 数据库、消息队列、自定义 TCP 协议只显示 TCP 可达；HTTPS 端口不做 TLS 握手，因此通常只有 TCP 结果；不跟随重定向、不读响应体、不发认证。
- **停止只作用于后台任务。** 调 `ctx.jobs.kill(jobId, ownerSessionId, reason)`，由任务自身收尾并触发完成通知；终端里的服务（Agent 终端或右侧栏终端）请到对应终端里停止（Ctrl+C 或关闭终端），插件只做观察，不写终端也不杀终端进程。
- **平台验证程度不同。** Windows 11 上真实跑过扫描器和看板；Linux（`ss`）与 macOS（`lsof`）的解析器有样例单测，但没有实机跑过，可能要在真实机器上修格式细节。

## 配置

在 bundle 的 `cordis.patch.yml` 的 `config` 里改，或在 profile 的覆盖层里改这一行。全部可选：

| 字段 | 默认 | 说明 |
|---|---|---|
| `scanIntervalMs` | `4000` | 有活动时的扫描间隔（1000–60000） |
| `idleScanIntervalMs` | `15000` | 空闲扫描间隔（不小于 scanIntervalMs，最大 300000） |
| `probeTimeoutMs` | `1200` | 单次 TCP / HTTP 探活超时（200–5000） |
| `allowKill` | `true` | 设为 `false` 关闭 `POST /service-board/api/kill`；快照的 `capabilities.kill` 为 `false`，面板隐藏停止按钮并显示只读提示 |
| `allowLog` | `true` | 设为 `false` 关闭 `POST /service-board/api/log`；快照的 `capabilities.log` 为 `false`，面板隐藏输出区 |

无端口自动发现和探活失败重试没有单独开关；`allowKill: false` 适合在共享给非 owner 的页面里只读观察。

## HTTP 接口

都挂在 Host 的 Web 服务上，前缀 `/service-board/api`，默认走 Web 服务的认证策略（需要已认证的 DSH Web 会话；无 cookie 返回 401）。只给本插件自己的面板用，不带 CORS 头。

| 方法与路径 | 作用 |
|---|---|
| `GET /service-board/api/snapshot` | 返回当前快照。可选 `?fresh=1` 先强制完成一次扫描再返回 |
| `POST /service-board/api/kill`，body `{ "id": "job:<jobId>" }` | 停止一个后台任务。只接受看板里存在的 job 行；终端的 id 会被 400 拒绝 |
| `POST /service-board/api/log`，body `{ "id", "cursor"?, "lines"? }` | 读一个任务的输出尾部（字节游标）或一个终端的滚动缓冲页（行偏移）。任务最多取 64 KB 尾部，终端最多 1000 行；`capabilities.log` 为 `false` 时 403 |

快照主要字段：`workspaces[]`、`services[]`、`stats{services,running,stopping,probing,degraded,unreachable,orphan,stopped,tasks}`、`scan{at,durationMs,errors,stale,portsOk,procsOk}`、`capabilities{kill,log}`、`hostName`、`platform`、`generatedAt`。每个服务有 `id`、`kind`（`job` / `terminal` / `process`）、`name`、`status`、`rawStatus`、`workspaceId`、`sessionId`、`pid`、`ports[]`（`port`、`addresses[]`、`url`、`loopback`、`tcp`、`httpStatus`、`latencyMs`、`probeError`、`checkedAt`）以及任务相关的 `jobId`、`command`、`startedAt`、`finishedAt`、`exitCode`、`detail`。`process` 是按工作区路径兜底归属的本机进程行，`sessionId` 为 `null`、没有日志也不能停止。终端行另有 `terminalChannel`（`agent-terminal` / `sidebar`）、`terminalOrigin`（`user` / `agent`，右侧栏终端记录谁打开的）、`terminalName`（终端标题；行名称优先取占用端口的进程命令名）、`terminalControl`（`user` / `agent`，表示谁在输入）。日志读取的边界：任务只能读到输出环形缓冲里还留着的字节（默认保留 256 KB，结束后裁剪到 16 KB），终端只能读到滚动缓冲内的行，更早的内容读不到。

## 数据与安全

- 不新增持久化，不写 Session 日志，不改 DSH 的其他插件，不注册模型工具，不给模型注入任何提示。
- 端口/进程扫描全部是只读系统查询，不监听新端口，不碰无关进程。
- 会从浏览器触发系统查询：`snapshot` 最多每几秒一次；每个已归属端口一次 TCP 连接，HTTP 候选再加一次 HEAD。
- 命令文本在离开 Host 前脱敏：URL 里的 `user:password@`、`Authorization` 头、`password/token/secret/api_key` 类赋值、`--password value` 形式、常见的 `sk-…`/`ghp_…` 前缀。展示截断到 2000 字符。**脱敏是模式匹配，不是保证**：不要在看板里展示你不想让同屏的人看到的命令。
- 「工作区路径兜底」会读取进程命令行里 `@` 引用的 JVM argfile，只为从中找出工作区路径：仅限绝对路径、普通文件、不超过 256 KB、且看起来是文本（含 NUL 即跳过）；读不到、超限或是二进制就静默跳过。argfile 内容不展示、不存储、不执行，只用一次路径匹配。
- 路由在 Web server 自带认证之外再加一层信任边界：`Host` 必须是回环地址（防 DNS rebinding），`Sec-Fetch-Site` 只接受 `same-origin` / `none`，有 `Origin` 时必须是回环且与 `Host` 同主机同端口，对端地址必须是回环；不满足返回 403。缺失标记不算可疑（同源 GET 通常两个都没有）。跨站页面即使带着有效 cookie 也调不动 `/kill` 和 `/log`。
- 不读取服务响应体，不保存任何 HTTP 响应内容。
- `/kill` 只要求「Web 会话已认证」；DSH 把 Host 共享给其他已配对 peer 时，对方也可能调用这个 POST。共享场景请设 `allowKill: false`，或者不要开放本页面。

## 开发

```text
index.js            Host 入口：resolveConfig、路由、apply
client.js           浏览器模块：React.createElement 手写，注册 main + sidebar.panellist
src/parsers.js      纯函数：netstat / ss / lsof / ps / PowerShell JSON 解析，进程树，命令匹配，名称推断，脱敏
src/scanner.js      平台扫描命令封装
src/probe.js        TCP + HTTP HEAD 探活
src/board.js        buildSnapshot（纯函数）与 Board（定时器、缓存、探活调度）
src/web-terminals.js  右侧栏交互终端采集（terminalController 运行时表，防御式读取）
src/logs.js          日志页组装：任务环形缓冲 → 文本页，终端屏幕页 → 统一形状
src/guard.js         路由信任边界：回环 Host / Sec-Fetch-Site / Origin / 对端地址
test/                node:test 单测：解析器、归属与状态合成、真实 loopback 探活、日志读取、请求防护、客户端形态
icon.svg            插件图标（36×36，服务机架 + 状态孔）
locale/en.json, zh.json  插件页标题、描述
cordis.patch.yml    bundle 行与默认配置
```

```sh
node --test test/        # 42 个用例，需要 Node 22+
```

零 npm 依赖，`npm test` 等价于上面的命令。Client 侧不 import 任何 `@deepseek-ai/dsh-client-*` 包，只用运行时模块表里的 `react` 和宿主主题变量（`--dsw-alias-*`）。

## 后续可以做的

- **显式声明通道**：给其他 Host 插件一个 `declare({ name, port, host, sessionId?, workspaceId? })`，也给外部启动器一个包装命令把自己的 PID/端口写进声明。能覆盖守护进程、远端宿主和系统分配端口，也是插件能给出「预期端口未监听 → 启动中」状态的前提。
- **接上 DSH job 的进程身份**：上游在 `JobView` 暴露 `placement` 后，把任务匹配从命令行启发式换成根 PID 的后代集合。
- **远端执行宿主**：在 exec host 侧执行同一套扫描与探活，结果带上主机标识。

## License

MIT
