FROM ocaml/opam:alpine-3.23-ocaml-5.5 AS build

USER root
RUN apk add --no-cache libev-dev gmp-dev sqlite-dev openssl-dev pkgconf
USER opam

WORKDIR /home/opam/service

COPY --chown=opam:opam apps/service/arkwaifu_service.opam apps/service/dune-project ./
RUN opam install . --deps-only --with-test -y

COPY --chown=opam:opam apps/service/lib ./lib
COPY --chown=opam:opam apps/service/bin ./bin
COPY --chown=opam:opam apps/service/test ./test
RUN opam exec -- dune runtest && opam exec -- dune build bin/main.exe

FROM build AS contract-test

COPY --chown=opam:opam apps/updateloop/src/arkwaifu.sql /tmp/arkwaifu.sql
ENV ARKWAIFU_SCHEMA_PATH=/tmp/arkwaifu.sql
RUN opam exec -- dune runtest --force

FROM alpine:3.23 AS runtime

RUN apk add --no-cache ca-certificates libev sqlite-libs libssl3

COPY --from=contract-test /home/opam/service/_build/default/bin/main.exe /usr/local/bin/arkwaifu-service

RUN adduser --disabled-password --gecos "" --uid 10001 arkwaifu
RUN install -d -o arkwaifu -g arkwaifu /var/lib/arkwaifu/database
USER 10001

EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/arkwaifu-service"]
