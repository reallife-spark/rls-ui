#!/usr/bin/env python3
"""Expose loopback-only Real-Life Spark services on the cluster interfaces.

The daemon, its OpenCode UI proxy and the WOPI host all bind 127.0.0.1. nginx on
megasrv reaches them over the WireGuard link (10.66.0.4); the Tailscale address
keeps the mobile app working. Nothing listens on a public interface.
"""
import logging
import select
import socket
import socketserver
import threading

# (listen host, listen port, loopback target port)
BINDINGS = [
    ("100.65.19.51", 8787, 8787),
    ("10.66.0.4", 8787, 8787),
    ("10.66.0.4", 8789, 8788),
    ("10.66.0.4", 8090, 8090),
    ("10.66.0.4", 8092, 8092),
]
BUFSIZE = 65536
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")


class Handler(socketserver.BaseRequestHandler):
    target_port = 0

    def handle(self):
        try:
            with socket.create_connection(("127.0.0.1", self.target_port), timeout=10) as upstream:
                self.request.settimeout(None)
                upstream.settimeout(None)
                endpoints = [self.request, upstream]
                while True:
                    readable, _, failed = select.select(endpoints, [], endpoints)
                    if failed or not readable:
                        break
                    for source in readable:
                        data = source.recv(BUFSIZE)
                        if not data:
                            return
                        (upstream if source is self.request else self.request).sendall(data)
        except OSError as error:
            logging.warning("expose %s failed: %s", self.target_port, error)


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def serve(host, port, target_port):
    handler = type(f"Handler{port}", (Handler,), {"target_port": target_port})
    logging.info("exposing %s:%d -> 127.0.0.1:%d", host, port, target_port)
    Server((host, port), handler).serve_forever()


if __name__ == "__main__":
    threads = []
    for host, port, target_port in BINDINGS:
        thread = threading.Thread(target=serve, args=(host, port, target_port), daemon=True)
        thread.start()
        threads.append(thread)
    for thread in threads:
        thread.join()
