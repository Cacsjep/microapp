# Build image for the Micro Services ACAP: the ACAP Native SDK plus Rust (aarch64 host, WASM engine),
# wasi-sdk (QuickJS is C and is compiled to WASM) and the manifest schema 2.2.0, which SDK 12.5.0
# does not bundle (Axis' guide "Use newer manifest schema in old SDK"). build.ps1 builds this image
# once; scripts/docker-build.sh then copies the project into a container of it (to /src, no folder
# is shared) and runs scripts/build.sh there.
ARG SDK_VERSION=12.5.0
FROM axisecp/acap-native-sdk:${SDK_VERSION}-aarch64-ubuntu24.04

ENV RUSTUP_HOME=/opt/rust/rustup \
    CARGO_HOME=/opt/rust/cargo \
    PATH=/opt/rust/cargo/bin:${PATH} \
    WASI_SDK=/opt/wasi-sdk \
    WASI_SDK_PATH=/opt/wasi-sdk

# A native compiler for the build tools (generator, precompiler); the SDK image has only the cross one.
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev && rm -rf /var/lib/apt/lists/*

RUN curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain stable \
      -t aarch64-unknown-linux-gnu -t wasm32-wasip2

ARG WASI_SDK_VERSION=25
RUN curl -fsSL "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${WASI_SDK_VERSION}/wasi-sdk-${WASI_SDK_VERSION}.0-x86_64-linux.tar.gz" \
      | tar -xz -C /opt && mv /opt/wasi-sdk-${WASI_SDK_VERSION}.0-x86_64-linux /opt/wasi-sdk

COPY application-manifest-schema-v2.2.0.json /opt/axis/acapsdk/axis-acap-manifest-tools/schema/schemas/v2/

# Rust links the host with the SDK's cross compiler, which needs the SDK environment (sysroot, flags).
# The compiler line is read from the SDK environment once, here: sourcing that environment at link
# time fails, because cargo sets LD_LIBRARY_PATH and the SDK script refuses to run with it.
RUN bash -c '. /opt/axis/acapsdk/environment-setup* >/dev/null && printf "#!/bin/bash\nexec %s \"\$@\"\n" "$CC" > /usr/local/bin/acap-cc' \
    && chmod +x /usr/local/bin/acap-cc && cat /usr/local/bin/acap-cc
ENV CARGO_TARGET_AARCH64_UNKNOWN_LINUX_GNU_LINKER=/usr/local/bin/acap-cc

WORKDIR /src
