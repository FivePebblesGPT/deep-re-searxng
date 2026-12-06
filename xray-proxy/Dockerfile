FROM ghcr.io/xtls/xray-core:26.11.9 AS xray
FROM docker.io/python:3.14-alpine
COPY --from=xray /usr/local/bin/xray /usr/local/bin/xray
COPY bootstrap.py /app/bootstrap.py
USER 1000:1000
ENTRYPOINT ["python", "/app/bootstrap.py"]
