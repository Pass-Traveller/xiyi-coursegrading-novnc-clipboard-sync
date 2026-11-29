# 无域名临时终端

在希翼容器的终端中执行：

```bash
bash /mnt/cgshare/xiyi-quick-terminal.sh
```

如果脚本没有放入 `/mnt/cgshare`，也可以从本地把 `scripts/xiyi-quick-terminal.sh` 的内容复制到容器中保存后执行。

脚本会：

- 临时下载 Cloudflare `cloudflared` 和 `ttyd` 官方发行版；
- 只在 `127.0.0.1:7681` 启动终端服务；
- 随机生成 Basic Auth 密码；
- 启动 Cloudflare Quick Tunnel 并输出 `trycloudflare.com` 地址。

用浏览器打开输出的地址，输入脚本显示的用户名和密码即可进入终端。Quick Tunnel 地址是临时的，终端进程结束后立即失效；不要把地址、密码或页面截图公开。

如果校园网阻断 Cloudflare 的默认 QUIC/HTTP3，脚本已经强制使用 HTTP/2。Cloudflare 文档说明 Tunnel 通过出站连接工作，Quick Tunnel 适用于临时 HTTP 服务；真正的 SSH 路由仍需要域名和客户端 `cloudflared`。
