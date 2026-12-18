#!/usr/bin/env bash
# Load test for the log pipe: steady output so a viewer can be watched while it arrives.
seq 1 "${LINES:-200000}" | awk '{ print; if (NR % 4000 == 0) system("sleep 1") }'
