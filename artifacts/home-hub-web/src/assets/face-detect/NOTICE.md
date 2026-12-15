# Face detection model

`blaze_face_full_range.tflite` is MediaPipe's BlazeFace full-range face
detection model, from
`https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_full_range/float16/latest/blaze_face_full_range.tflite`
(downloaded 2026-12-15, 1,083,786 bytes). It is © Google LLC, released under
the Apache License 2.0 (the MediaPipe model card's licence), as is the
`@mediapipe/tasks-vision` runtime that runs it.

It only finds where faces are in a photo, in the parent's browser
(`src/lib/faceDetect.ts`). It does not recognise or match anyone.
