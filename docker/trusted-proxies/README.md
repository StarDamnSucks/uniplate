# 可信代理声明目录

`docker/nginx.conf` 通过 `include /etc/nginx/trusted-proxies/*.conf;` 读取本目录，
`docker-compose.prod.yml` 的 `web` 服务默认把本目录挂载到容器内同一路径。

只有当 **前置网关（ALB / Cloudflare / 独立 Nginx 等）与 web 容器不在同一回环地址**
时才需要在这里补充声明：否则 nginx 不信任 `X-Forwarded-For`，所有请求都会以
nginx 自身的 IP 进入 API 的 `ADMIN_IP_ALLOWLIST` 判断，审计日志里的客户端 IP
也会失真。

每个 `*.conf` 文件写一条（或同一网关的多条）`set_real_ip_from`：

```nginx
# docker/trusted-proxies/alb.conf
set_real_ip_from 10.0.0.0/16;
```

注意：

- 只写网关真实地址/网段，不要为省事放开整段私网（尤其 `172.16.0.0/12`，它覆盖
  大量 VPN、企业内网与 K8s Pod 网段）。`WEB_BIND_ADDRESS=0.0.0.0` 时，同网段
  客户端可以自带 `X-Forwarded-For` 绕过 `ADMIN_IP_ALLOWLIST` 并污染审计日志。
- 修改后重启 web 容器（`docker compose -f docker-compose.prod.yml restart web`）。
- 本文件不会被 nginx 读取（只匹配 `*.conf`），目录为空也不影响启动。
