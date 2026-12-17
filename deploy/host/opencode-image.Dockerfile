FROM debian:bookworm-slim

# A minimal but capable agent environment: the OpenCode server plus the tools
# its shell runs need. The user's Home is bind-mounted at /workspace and HOME
# points there, so the agent's config and state live with the user.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates git bash curl less ripgrep jq procps tini tzdata \
    && rm -rf /var/lib/apt/lists/*

COPY opencode /usr/local/bin/opencode
RUN chmod 0755 /usr/local/bin/opencode

WORKDIR /workspace
EXPOSE 4096

ENTRYPOINT ["tini", "--", "/usr/local/bin/opencode", "serve", "--hostname", "0.0.0.0", "--port", "4096"]
