# VicoDeck 匿名在线统计服务

该服务只记录客户端随机生成的匿名 UUID、VicoDeck 版本和最后心跳时间。
它不接收用户名、硬件标识、键盘地址、语音内容或用户配置。

## 接口

- `POST /api/online/heartbeat`：更新匿名实例的最后活跃时间，同时返回在线人数。
- `GET /api/online/count`：返回最近 130 秒内发送过心跳的实例数量。

VicoDeck 每 60 秒发送一次心跳。服务使用进程内存保存状态，服务重启后在线人数会
暂时归零，客户端下一次心跳后会自动恢复。该行为不会影响软件的设备连接等核心功能。

## 部署

生产环境由 PM2 以 `vico-online-presence` 名称运行 `server.cjs`，默认只监听
`127.0.0.1:3012`。Nginx 将更新域名的 `/api/online/` 转发到该端口，并对响应设置
`Cache-Control: no-store`。

```nginx
location ^~ /api/online/ {
    proxy_pass http://127.0.0.1:3012;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_connect_timeout 3s;
    proxy_read_timeout 10s;
    add_header Cache-Control "no-store, no-cache, must-revalidate" always;
}
```
