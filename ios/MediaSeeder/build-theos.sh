#!/bin/sh
set -eu
cd "$(dirname "$0")"
: "${THEOS:?Set THEOS to an isolated Theos installation with the Swift toolchain and iOS 16.5 SDK}"
make -f Makefile.theos -j1 DEBUG=0 FINALPACKAGE=1
python3 package-theos.py
