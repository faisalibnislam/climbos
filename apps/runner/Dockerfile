# Build from the repository root: docker build -f apps/runner/Dockerfile .
# Keep this tag and the "playwright" version in package.json the same. Update both before each deploy, for WebKit's security fixes.
FROM mcr.microsoft.com/playwright:v1.66.1-noble AS whisper
# whisper.cpp writes out what is said in a video (src/speech.ts). Tag, revision and checksums are explained in the README.
RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake && rm -rf /var/lib/apt/lists/*
WORKDIR /whisper
ADD --checksum=sha256:7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445 https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.6.tar.gz source.tar.gz
ADD --checksum=sha256:60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe --chmod=644 https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-base.bin ggml-base.bin
# GGML_NATIVE is off because the machine that builds isn't the one that runs it.
RUN tar xzf source.tar.gz && cmake -S whisper.cpp-1.9.6 -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_SERVER=OFF \
  && cmake --build build -j --target whisper-cli && build/bin/whisper-cli --help > /dev/null 2>&1

FROM mcr.microsoft.com/playwright:v1.66.1-noble
RUN apt-get update && apt-get install -y --no-install-recommends iptables && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@10.34.5
WORKDIR /app
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json ./
COPY packages/engine packages/engine
COPY packages/email packages/email
COPY packages/errors packages/errors
COPY packages/scenes packages/scenes
COPY apps/cloud apps/cloud
COPY apps/runner apps/runner
COPY --from=whisper /whisper/build/bin/whisper-cli /whisper/ggml-base.bin /whisper/whisper.cpp-1.9.6/samples/jfk.wav /opt/whisper/
ENV NODE_ENV=production PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 WHISPER_BIN=/opt/whisper/whisper-cli WHISPER_MODEL=/opt/whisper/ggml-base.bin
RUN pnpm install --frozen-lockfile --prod --filter @climbos/runner...
WORKDIR /app/apps/runner
EXPOSE 8080
CMD ["./start.sh"]
