# Recording archive encoder

The Linux x86-64 recorder loads `archive-linux-x64.node` to write BVR1 records and compute CRC-32/ISO-HDLC checksums. The JavaScript encoder in `recorder/files/archive.js` provides a fallback.

Run `./build.sh` with Python 3 and Zig 0.13.0 available, or set `ZIG` to that compiler's executable. The script writes the shared library to `recorder/files/archive-linux-x64.node` and targets the glibc 2.17 ABI. It generates the checksum lookup table in its temporary build directory.

The N-API headers in `include/` come from [Node.js v8.16.2](https://github.com/nodejs/node/tree/v8.16.2/src). Their license is included in `include/NODE-LICENSE`.
