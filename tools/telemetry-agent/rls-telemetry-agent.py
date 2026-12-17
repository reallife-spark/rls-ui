#!/usr/bin/env python3
"""Read-only cluster telemetry agent for the Real-Life Spark cockpit.

Serves the JSON shape consumed by server/telemetry.go on GET / (also /metrics).
It reads /proc and /sys (and queries nvidia-smi when present); it never writes
to the host and needs no root.
"""
import argparse
import json
import os
import shutil
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PROC = "/proc"
THERMAL = "/sys/class/thermal"


def read_text(path, default=""):
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return handle.read()
    except OSError:
        return default


class Sampler:
    def __init__(self):
        self.lock = threading.Lock()
        self.prev_total = None
        self.prev_idle = None
        self.prev_cores = {}

    @staticmethod
    def _cpu_times():
        total = 0
        idle = 0
        cores = {}
        for line in read_text(os.path.join(PROC, "stat")).splitlines():
            if not line.startswith("cpu"):
                continue
            fields = line.split()
            if len(fields) < 5:
                continue
            values = []
            for raw in fields[1:]:
                try:
                    values.append(int(raw))
                except ValueError:
                    values.append(0)
            ticks = sum(values)
            idle_ticks = values[3] + (values[4] if len(values) > 4 else 0)
            if fields[0] == "cpu":
                total, idle = ticks, idle_ticks
                continue
            try:
                index = int(fields[0][3:])
            except ValueError:
                continue
            cores[index] = (ticks, idle_ticks)
        return total, idle, cores

    @staticmethod
    def _percent(total_delta, idle_delta):
        if total_delta <= 0:
            return 0
        busy = total_delta - idle_delta
        return max(0, min(100, int(busy * 100 / total_delta)))

    @staticmethod
    def _mem_percent():
        total = 0
        available = 0
        for line in read_text(os.path.join(PROC, "meminfo")).splitlines():
            fields = line.split()
            if len(fields) < 2:
                continue
            try:
                value = int(fields[1])
            except ValueError:
                continue
            if fields[0] == "MemTotal:":
                total = value
            elif fields[0] == "MemAvailable:":
                available = value
        if total <= 0 or available > total:
            return 0
        return max(0, min(100, int((total - available) * 100 / total)))

    @staticmethod
    def _temp_c():
        zones = []
        try:
            entries = sorted(os.listdir(THERMAL))
        except OSError:
            return 0
        for entry in entries:
            if not entry.startswith("thermal_zone"):
                continue
            raw = read_text(os.path.join(THERMAL, entry, "temp")).strip()
            kind = read_text(os.path.join(THERMAL, entry, "type")).strip()
            try:
                value = int(raw) // 1000
            except ValueError:
                continue
            if 0 < value < 150:
                zones.append((kind, value))
        for kind, value in zones:
            if kind in ("x86_pkg_temp", "CPU-therm", "cpu-thermal", "soc_thermal"):
                return value
        return zones[0][1] if zones else 0

    @staticmethod
    def _gpu_percent():
        # Jetson exposes a 0-1000 load counter; x86 hosts have no file and
        # report 0 rather than inventing a GPU sample.
        raw = read_text("/sys/devices/gpu.0/load").strip()
        if raw:
            try:
                return max(0, min(100, int(raw) // 10))
            except ValueError:
                pass
        return 0

    @staticmethod
    def _parse_nvidia_smi(output):
        # nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total
        #   --format=csv,noheader,nounits  -> "7, 123, 4096"
        for line in output.splitlines():
            fields = [field.strip() for field in line.split(",")]
            if len(fields) < 3:
                continue
            try:
                percent = max(0, min(100, int(float(fields[0]))))
                used_mib = float(fields[1])
                total_mib = float(fields[2])
            except ValueError:
                continue
            if total_mib <= 0:
                continue
            return {
                "gpu": percent,
                "vram": "%d/%d GB" % (round(used_mib / 1024), round(total_mib / 1024)),
            }
        return None

    @staticmethod
    def _nvidia_gpu():
        smi = shutil.which("nvidia-smi")
        if not smi:
            return None
        try:
            result = subprocess.run(
                [smi, "--query-gpu=utilization.gpu,memory.used,memory.total",
                 "--format=csv,noheader,nounits"],
                capture_output=True, text=True, timeout=2, check=False,
            )
        except (OSError, subprocess.SubprocessError):
            return None
        if result.returncode != 0:
            return None
        return Sampler._parse_nvidia_smi(result.stdout)

    @staticmethod
    def _processes():
        rows = []
        try:
            entries = os.listdir(PROC)
        except OSError:
            return []
        for entry in entries:
            if not entry.isdigit():
                continue
            pid = int(entry)
            try:
                with open(os.path.join(PROC, entry, "statm"), "r", encoding="utf-8") as handle:
                    rss_pages = int(handle.read().split()[1])
            except (OSError, ValueError, IndexError):
                continue
            name = read_text(os.path.join(PROC, entry, "comm")).strip()
            if name:
                rows.append((rss_pages, pid, name))
        rows.sort(reverse=True)
        return [{"name": name, "pid": pid} for _, pid, name in rows[:8]]

    def sample(self):
        with self.lock:
            total, idle, cores = self._cpu_times()
            if self.prev_total is None:
                cpu = 0
                core_values = [0] * len(cores)
            else:
                cpu = self._percent(total - self.prev_total, idle - self.prev_idle)
                core_values = []
                for index in sorted(cores):
                    ticks, idle_ticks = cores[index]
                    prev_ticks, prev_idle = self.prev_cores.get(index, (ticks, idle_ticks))
                    core_values.append(self._percent(ticks - prev_ticks, idle_ticks - prev_idle))
            self.prev_total = total
            self.prev_idle = idle
            self.prev_cores = cores
            temperature = self._temp_c()
            gpu = self._nvidia_gpu()
            if gpu is None:
                gpu = {"gpu": self._gpu_percent()}
            sample = {
                "cpu": cpu,
                "gpu": gpu["gpu"],
                "mem": self._mem_percent(),
                "temp": temperature,
                "cores": core_values,
                "processes": self._processes(),
                "throttled": temperature >= 90,
            }
            if gpu.get("vram"):
                sample["vram"] = gpu["vram"]
            return sample


class Handler(BaseHTTPRequestHandler):
    sampler = None
    allowed = set()

    def do_GET(self):
        if self.allowed and self.client_address[0] not in self.allowed:
            self.send_error(403, "forbidden")
            return
        if self.path not in ("/", "/metrics", "/health"):
            self.send_error(404, "not found")
            return
        body = {"ok": True} if self.path == "/health" else self.sampler.sample()
        payload = json.dumps(body, separators=(",", ":")).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, fmt, *args):
        return


def main():
    parser = argparse.ArgumentParser(description="RLS read-only telemetry agent")
    parser.add_argument("--bind", default="0.0.0.0", help="listen address (default 0.0.0.0)")
    parser.add_argument("--port", type=int, default=8790, help="listen port (default 8790)")
    parser.add_argument("--allow", action="append", default=[],
                        help="allowed client IP; repeat for more (default: any)")
    args = parser.parse_args()
    Handler.sampler = Sampler()
    Handler.allowed = set(args.allow)
    server = ThreadingHTTPServer((args.bind, args.port), Handler)
    print("rls-telemetry-agent listening on %s:%d" % (args.bind, args.port), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
