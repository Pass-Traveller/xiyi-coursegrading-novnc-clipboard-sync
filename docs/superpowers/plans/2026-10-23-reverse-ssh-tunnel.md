# 反向 SSH 隧道实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 通过腾讯云服务器建立一个只对本机开放的反向 SSH 入口，使用户能够在希翼网页卡死时进入实验虚拟机终端。

**Architecture:** 实验容器运行本地 SSH 服务（仅监听回环地址），容器主动通过密钥 SSH 到腾讯云服务器，并在服务器本地建立反向端口。用户先在腾讯云服务器上通过该端口进入容器；插件接入放在隧道验证成功之后。

**Tech Stack:** Ubuntu/Debian OpenSSH、腾讯云安全组、`ssh`/可选 `autossh`、Windows OpenSSH 客户端；不修改现有浏览器剪贴板桥接代码。

**Spec:** `docs/reverse-ssh-tunnel-spec.md`

## Global Constraints

- 不开放或转发 Docker `2376` 端口。
- 中继服务器上的反向转发端口只绑定到 `127.0.0.1`，不暴露给公网。
- 使用密钥认证，禁用隧道账号密码登录。
- 首次只做手动连接验证，确认成功后再做持久化。
- 不修改当前实验标签页，也不在插件日志中保存 SSH 私钥、密码、VNC 密码或页面令牌。

## Review Focus

- 腾讯云安全组只允许 SSH 管理端口，反向端口不能从公网访问；在任务 1 中检查。
- 容器没有 systemd 或 `openssh-server`；任务 2 必须先探测再选择启动方式。
- 校园网封锁出站 22；任务 3 必须验证 22，失败时再规划 443 备用入口。
- 反向端口绑定到公网地址；任务 4 用 `ss` 验证只能看到 `127.0.0.1:22222`。
- 容器重启后密钥或进程消失；任务 5 明确持久化位置和重建后的恢复步骤。

### Task 1: 腾讯云中继服务器基线

**Files:**
- Create: 腾讯云服务器上的 `/etc/ssh/sshd_config.d/xiyi-relay.conf`
- Create: 腾讯云服务器上的 `xiyi-tunnel` 专用用户及其 `~/.ssh/authorized_keys`

**Interfaces:**
- Consumes: 腾讯云公网 IP、当前管理账号、云安全组配置。
- Produces: 仅允许密钥认证的中继账号；允许 `127.0.0.1:22222` 作为反向监听端口。

- [ ] 确认腾讯云服务器系统、公网 IP、管理 SSH 端口和安全组规则；只允许管理端口入站，暂不开放 `22222`。
- [ ] 创建无密码登录的 `xiyi-tunnel` 账号，并配置独立密钥；禁止该账号获得交互式 shell、X11 转发和代理转发。
- [ ] 在 `Match User xiyi-tunnel` 中只允许远程转发，并限制 `PermitListen` 为 `127.0.0.1:22222`。
- [ ] 重载 sshd 后用 `sshd -t` 和一次新的管理 SSH 会话验证配置，避免锁死服务器。

### Task 2: 实验容器本地 SSH 服务

**Files:**
- Create: 容器内 `/etc/ssh/sshd_config.d/xiyi-rescue.conf`
- Create: 容器内的救援用户密钥目录（默认 `/root/.ssh`，若容器支持则使用专用管理用户）

**Interfaces:**
- Consumes: Task 1 生成的中继公钥和容器 root 权限。
- Produces: 仅监听 `127.0.0.1:2222` 的 SSH 服务，供反向隧道转发。

- [ ] 检查 `command -v sshd`、`ssh -V`、`cat /etc/os-release`，确认是否已有 OpenSSH；只有在允许联网且确有需要时安装 `openssh-server`。
- [ ] 配置 `ListenAddress 127.0.0.1`、`Port 2222`、`PasswordAuthentication no`、`PermitRootLogin prohibit-password`，并只允许指定密钥用户。
- [ ] 创建或确认用于进入容器的密钥；私钥只保存在容器中，不写入插件日志或网页剪贴板。
- [ ] 以 `ss -lntp` 验证服务只监听 `127.0.0.1:2222`，不能监听 `0.0.0.0`。

### Task 3: 手动建立并验证反向隧道

**Files:**
- Create: 容器内临时连接命令或 `/mnt/cgshare` 下的权限为 600 的连接脚本

**Interfaces:**
- Consumes: Task 1 的中继账号和地址、Task 2 的本地 SSH 端口。
- Produces: 中继服务器 `127.0.0.1:22222` 到容器 `127.0.0.1:2222` 的有效转发。

- [ ] 从容器测试到腾讯云管理 SSH 端口的出站 TCP 连接；只验证该地址和端口。
- [ ] 使用 `ExitOnForwardFailure=yes`、`ServerAliveInterval=30`、`ServerAliveCountMax=3` 建立 `ssh -N -R 127.0.0.1:22222:127.0.0.1:2222` 隧道。
- [ ] 在腾讯云服务器上用 `ss -lntp` 确认只出现 `127.0.0.1:22222`，不能出现 `0.0.0.0:22222`。
- [ ] 从腾讯云服务器执行 `ssh -p 22222 <容器用户>@127.0.0.1`，确认能获得实验容器终端。
- [ ] 如果出站 22 被校园网阻断，只在腾讯云上增加一个 SSH 监听端口（优先 443，且先确认未占用），然后重复本任务；不改变反向端口绑定策略。

### Task 4: 断线保持与安全验证

**Files:**
- Create: 容器内 `/mnt/cgshare/xiyi-reverse-ssh.sh`
- Optional: 容器内 `autossh` 配置或轻量循环守护脚本

**Interfaces:**
- Consumes: Task 3 的已验证连接命令。
- Produces: 网络短暂中断后可重连的隧道；失败时有明确退出状态，不泄露凭证。

- [ ] 先用普通 `ssh` 验证成功，再决定使用 `autossh` 或带退避时间的 shell 循环；不要直接把未验证命令注册为后台服务。
- [ ] 脚本设置私钥和脚本权限为 600，禁止把密码、私钥和完整 SSH 命令写入日志。
- [ ] 模拟断网或杀掉 SSH 客户端，确认隧道能在退避后重连；确认容器重建后仍需重新启动脚本。
- [ ] 在腾讯云服务器上确认 `22222` 只绑定回环地址，并保持云安全组没有该端口入站规则。

### Task 5: 插件接入（隧道验证后的独立子项目）

**Files:**
- Modify: `extension/popup.html`, `extension/popup.js`（仅增加连接信息/复制命令入口）
- Create: `extension/ssh-connection.html`（仅在决定使用 WebSocket 网关后创建）
- Optional Create: Windows Native Messaging host（独立于浏览器扩展）

**Interfaces:**
- Consumes: Task 3 的中继地址和本地端口约定。
- Produces: 不接管现有实验标签页的终端入口；默认不保存私钥。

- [ ] 第一版只提供“复制 Windows SSH 命令”和状态检查，使用系统 `ssh` 客户端完成连接。
- [ ] 若需要浏览器内终端，再单独部署 SSH-over-WebSocket 网关或 Native Messaging host；浏览器扩展不直接实现原生 TCP SSH。
- [ ] 在当前希翼标签页保持打开并进行实验时验证插件入口，确认不会刷新、注入或修改该标签页。

## Verification Commands

- 容器：`ss -lntp` 应只显示 SSH 的 `127.0.0.1:2222`，不应新增公网 SSH 监听。
- 中继服务器：`ss -lntp | grep 22222` 应显示 `127.0.0.1:22222`，不应显示 `0.0.0.0:22222`。
- 中继服务器：`ssh -p 22222 <容器用户>@127.0.0.1` 应进入容器。
- Windows：只连接腾讯云服务器的管理地址，不直接连接 `100.64.0.13`。
