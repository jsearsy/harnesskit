# Security Policy — HarnessKit

**Publisher:** Hypnotic Assembly LLC  
**Security Contact:** `jsears1505@gmail.com`

## Zero-Dependency, Zero-Egress Design
- The directory bundle (`plugin/`) contains only UTF-8 Markdown skills, slash commands, and manifest metadata.
- The open-source CLI and local stdio MCP server at the repo root use **zero third-party runtime dependencies** (pure Node.js 22 standard library) and make **zero outbound network connections**.

## Reporting a Vulnerability
Please report security issues privately to `jsears1505@gmail.com` with reproduction steps. We aim to acknowledge reports within 2 business days.
