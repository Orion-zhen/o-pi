# o-pet

[o-pet](https://github.com/Orion-zhen/o-pet) 是独立的桌面宠物应用。opi 适配器监听会话与工具事件，通过本地 JSON Lines IPC 发送状态。

## 启动

按 o-pet 仓库说明安装平台依赖并运行桌宠：

```bash
git clone git@github.com:Orion-zhen/o-pet.git
cd o-pet
cargo run --release
```

默认端点由两端按平台规则确定。需要指定时，为两个进程设置相同的 `O_PET_ENDPOINT`，例如 Linux：

```bash
export O_PET_ENDPOINT="$XDG_RUNTIME_DIR/o-pet.sock"
```

opi 在会话开始时解析端点。无法解析时，该会话不启用桌宠。Unix 端点目录由桌宠创建，opi 每次连接前都检查目录所有者和权限。连接失败后，下一次会话事件会触发重连。

协议与端点规则见 [o-pet README](https://github.com/Orion-zhen/o-pet#ipc-协议)。适配入口为 `src/harness/integrations/o-pet/session.ts`，客户端位于 `src/harness/integrations/o-pet/`。
