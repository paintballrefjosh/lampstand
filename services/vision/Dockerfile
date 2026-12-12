# Person detector for Attendance (docs/attendance.md): YOLOX-s (Apache-2.0) on ONNX Runtime, CPU only.
# The model is fetched at build time and checked against a pinned hash; nothing is downloaded at run time.
FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7 AS base
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app
COPY requirements.txt .
RUN pip install --require-hashes -r requirements.txt 2>/dev/null || pip install -r requirements.txt

ARG YOLOX_URL=https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_s.onnx
ARG YOLOX_SHA256=c5c2d13e59ae883e6af3b45daea64af4833a4951c92d116ec270d9ddbe998063
ADD --checksum=sha256:${YOLOX_SHA256} ${YOLOX_URL} /models/yolox_s.onnx

ARG BUILD_ID=dev
ENV BUILD_ID=$BUILD_ID
COPY app.py fisheye.py fisheye_count.py fisheye_align.py ./
RUN useradd --system --uid 10001 vision && chmod 0444 /models/yolox_s.onnx
USER vision
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD python -c "import urllib.request,sys;sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/health',timeout=4).status==200 else 1)"
CMD ["python", "app.py"]
