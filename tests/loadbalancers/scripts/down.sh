#!/usr/bin/env bash
# Removes this trial's containers, network and volumes (project lbtrial). Nothing else.
. "$(dirname "$0")/lib.sh"
"${COMPOSE[@]}" down -v --remove-orphans
