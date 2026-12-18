#!/usr/bin/env bash
# Production web build; the dist is uploaded by finish.ts afterwards.
exec bun run build:spa
