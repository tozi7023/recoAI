package com.recobystackapp.mlkitpose

import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.pose.Pose
import com.google.mlkit.vision.pose.PoseDetection
import com.google.mlkit.vision.pose.PoseLandmark
import com.google.mlkit.vision.pose.defaults.PoseDetectorOptions

class MLKitPoseModule(private val reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {

  private val detector by lazy {
    val options = PoseDetectorOptions.Builder()
      .setDetectorMode(PoseDetectorOptions.SINGLE_IMAGE_MODE)
      .build()
    PoseDetection.getClient(options)
  }

  override fun getName(): String = "MLKitPoseModule"

  private fun putPoseLandmarks(target: WritableMap, pose: Pose) {
    fun putLandmark(name: String, type: Int) {
      val landmark = pose.getPoseLandmark(type) ?: return
      val point = Arguments.createMap()
      point.putDouble("x", landmark.position.x.toDouble())
      point.putDouble("y", landmark.position.y.toDouble())
      point.putDouble("z", landmark.position3D.z.toDouble())
      point.putDouble("visibility", landmark.inFrameLikelihood.toDouble())
      target.putMap(name, point)
    }

    putLandmark("nose", PoseLandmark.NOSE)
    putLandmark("leftEyeInner", PoseLandmark.LEFT_EYE_INNER)
    putLandmark("leftEye", PoseLandmark.LEFT_EYE)
    putLandmark("leftEyeOuter", PoseLandmark.LEFT_EYE_OUTER)
    putLandmark("rightEyeInner", PoseLandmark.RIGHT_EYE_INNER)
    putLandmark("rightEye", PoseLandmark.RIGHT_EYE)
    putLandmark("rightEyeOuter", PoseLandmark.RIGHT_EYE_OUTER)
    putLandmark("leftEar", PoseLandmark.LEFT_EAR)
    putLandmark("rightEar", PoseLandmark.RIGHT_EAR)
    putLandmark("leftMouth", PoseLandmark.LEFT_MOUTH)
    putLandmark("rightMouth", PoseLandmark.RIGHT_MOUTH)
    putLandmark("leftShoulder", PoseLandmark.LEFT_SHOULDER)
    putLandmark("rightShoulder", PoseLandmark.RIGHT_SHOULDER)
    putLandmark("leftElbow", PoseLandmark.LEFT_ELBOW)
    putLandmark("rightElbow", PoseLandmark.RIGHT_ELBOW)
    putLandmark("leftWrist", PoseLandmark.LEFT_WRIST)
    putLandmark("rightWrist", PoseLandmark.RIGHT_WRIST)
    putLandmark("leftHip", PoseLandmark.LEFT_HIP)
    putLandmark("rightHip", PoseLandmark.RIGHT_HIP)
    putLandmark("leftKnee", PoseLandmark.LEFT_KNEE)
    putLandmark("rightKnee", PoseLandmark.RIGHT_KNEE)
    putLandmark("leftAnkle", PoseLandmark.LEFT_ANKLE)
    putLandmark("rightAnkle", PoseLandmark.RIGHT_ANKLE)
    putLandmark("leftHeel", PoseLandmark.LEFT_HEEL)
    putLandmark("rightHeel", PoseLandmark.RIGHT_HEEL)
    putLandmark("leftFootIndex", PoseLandmark.LEFT_FOOT_INDEX)
    putLandmark("rightFootIndex", PoseLandmark.RIGHT_FOOT_INDEX)
  }

  private fun analyzeBitmapFrame(bitmap: Bitmap, timestampMs: Long, output: WritableArray, onDone: () -> Unit, onError: (Exception) -> Unit) {
    val image = InputImage.fromBitmap(bitmap, 0)

    detector.process(image)
      .addOnSuccessListener { pose ->
        val landmarksMap = Arguments.createMap()
        putPoseLandmarks(landmarksMap, pose)

        if (landmarksMap.toHashMap().isNotEmpty()) {
          val frameMap = Arguments.createMap()
          frameMap.putBoolean("detected", true)
          frameMap.putDouble("ts", timestampMs.toDouble())
          frameMap.putInt("width", bitmap.width)
          frameMap.putInt("height", bitmap.height)
          frameMap.putMap("landmarks", landmarksMap)
          output.pushMap(frameMap)
        }

        onDone()
      }
      .addOnFailureListener { error ->
        onError(error)
      }
  }

  @ReactMethod
  fun analyzeVideo(path: String, intervalMs: Int, maxFrames: Int, promise: Promise) {
    val retriever = MediaMetadataRetriever()
    val output = Arguments.createArray()

    try {
      retriever.setDataSource(path)

      val durationMs = retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
      if (durationMs <= 0L) {
        retriever.release()
        promise.resolve(output)
        return
      }

      val safeIntervalMs = intervalMs.coerceAtLeast(300)
      val safeMaxFrames = maxFrames.coerceIn(1, 120)
      val timestamps = mutableListOf<Long>()

      var t = 0L
      while (t <= durationMs && timestamps.size < safeMaxFrames) {
        timestamps.add(t)
        t += safeIntervalMs
      }

      fun processAt(index: Int) {
        if (index >= timestamps.size) {
          retriever.release()
          promise.resolve(output)
          return
        }

        val timestampMs = timestamps[index]
        val bitmap = retriever.getFrameAtTime(timestampMs * 1000, MediaMetadataRetriever.OPTION_CLOSEST)

        if (bitmap == null) {
          processAt(index + 1)
          return
        }

        analyzeBitmapFrame(
          bitmap,
          timestampMs,
          output,
          onDone = {
            bitmap.recycle()
            processAt(index + 1)
          },
          onError = { error ->
            bitmap.recycle()
            retriever.release()
            promise.reject("POSE_FRAME_FAILED", error.message, error)
          },
        )
      }

      processAt(0)
    } catch (error: Exception) {
      try {
        retriever.release()
      } catch (_: Exception) {
      }
      promise.reject("VIDEO_POSE_ANALYZE_ERROR", error.message, error)
    }
  }
}
