# RLS telemetry agent

Read-only host sampler for the cockpit's cluster strip. The daemon on `raxxar`
polls each node with `GET /` and merges the result into its telemetry snapshot.

## Contract

`GET /` and `GET /metrics` return:

```json
{
  "cpu": 12,
  "gpu": 34,
  "vram": "1/4 GB",
  "mem": 55,
  "temp": 52,
  "cores": [4, 9, 18],
  "processes": [{ "name": "node", "pid": 1234 }],
  "throttled": false
}
```

`GET /health` returns `{"ok":true}`. When `nvidia-smi` is installed the agent
reports GPU utilization and `vram` as `<used>/<total> GB`; otherwise `gpu` is
the Jetson `/sys/devices/gpu.0/load` counter divided by 10 and x86 hosts report
`0` with no `vram` field. On x86 with an NVIDIA GPU, install the proprietary
NVIDIA driver (e.g. `sudo ubuntu-drivers install`) so `nvidia-smi` works.

## Deploy (agx32, agx64, vmfarm)

```sh
scp tools/telemetry-agent/rls-telemetry-agent.py <host>:/tmp/
scp tools/telemetry-agent/rls-telemetry-agent.service <host>:/tmp/
ssh <host> 'sudo install -m 0755 /tmp/rls-telemetry-agent.py /usr/local/bin/rls-telemetry-agent &&
           sudo install -m 0644 /tmp/rls-telemetry-agent.service /etc/systemd/system/rls-telemetry-agent.service &&
           sudo systemctl daemon-reload && sudo systemctl enable --now rls-telemetry-agent'
```

The service runs as a `DynamicUser`, needs no root and only reads `/proc` and
`/sys`. The unit passes `--allow 192.168.178.126`, so only the cockpit host
(current LAN address) can read it; add another `--allow` for a second source.
If the host firewall is active, also restrict `8790/tcp` to the same address.

## Verify

```sh
curl -s http://192.168.178.22:8790/health
curl -s http://192.168.178.21:8790/
curl -s http://192.168.178.135:8790/
python3 tools/telemetry-agent/test_rls_telemetry_agent.py
```

## Rollback

```sh
ssh <host> 'sudo systemctl disable --now rls-telemetry-agent &&
            sudo rm /etc/systemd/system/rls-telemetry-agent.service /usr/local/bin/rls-telemetry-agent &&
            sudo systemctl daemon-reload'
```
