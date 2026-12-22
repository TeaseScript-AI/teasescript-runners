<script setup lang="ts">
import { useEventListener, useIntervalFn } from "@vueuse/core";
import { onBeforeUnmount, ref, watch } from "vue";

// A live, local preview of the session camera. It never captures: the script takes photos through `takePhoto()`.
// Mirrored like a selfie view by default, so moving left moves the image left; photos themselves stay unmirrored. It
// fills the frame its window draws.
const props = withDefaults(defineProps<{ track: MediaStreamTrack; mirrored?: boolean }>(), {
  mirrored: true,
});
const emit = defineEmits<{ aspect: [ratio: number]; stalled: [] }>();
const video = ref<HTMLVideoElement | null>(null);
// The camera's aspect ratio once a frame has a size; webcams commonly deliver 4:3. A browser may play frames before
// they have a size, as Firefox does with some cameras, so playing frames are measured too; only a change is reported.
const ratio = ref(4 / 3);
let reported: number | null = null;
function measured() {
  const element = video.value;
  if (!element?.videoWidth || !element.videoHeight) return;
  const measuredRatio = element.videoWidth / element.videoHeight;
  if (measuredRatio === reported) return;
  reported = ratio.value = measuredRatio;
  emit("aspect", measuredRatio);
}

// A picture that stops while the page is shown, as when another app took the camera, is reported once, so the camera
// can open again. Frames are counted as the browser presents them, or, without that, as the video's time advances.
const STALL_MS = 3_000;
let lastFrame = performance.now();
let stallReported = false;
let lastTime = -1;
function framed() {
  lastFrame = performance.now();
  stallReported = false;
}
function counted(element: HTMLVideoElement) {
  if (video.value !== element) return;
  framed();
  element.requestVideoFrameCallback(() => counted(element));
}
function timed() {
  const time = video.value?.currentTime ?? -1;
  if (time !== lastTime) framed();
  lastTime = time;
}
useIntervalFn(() => {
  const element = video.value;
  // A hidden page renders no frames, and a refused play() of a live camera is not the camera's fault; Firefox also
  // pauses a video whose camera ended.
  const refused = element?.paused === true && props.track.readyState === "live";
  if (!element || refused || document.visibilityState === "hidden" || stallReported) return;
  if (!("requestVideoFrameCallback" in element)) timed();
  if (performance.now() - lastFrame < STALL_MS) return;
  stallReported = true;
  emit("stalled");
}, 1_000);
// Frames resume some time after the page is shown again.
useEventListener(document, "visibilitychange", framed);

watch(
  [video, () => props.track],
  ([element, track]) => {
    if (!element) return;
    element.srcObject = new MediaStream([track]);
    framed();
    // Muted inline video may play without a user activation; a refusal leaves the element showing its first frame.
    element.play().catch(() => {});
  },
  { immediate: true },
);
watch(video, (element) => {
  if (element && "requestVideoFrameCallback" in element) counted(element);
});
onBeforeUnmount(() => {
  // Detaching never stops the track: the session camera stays open for `takePhoto()`.
  if (video.value) video.value.srcObject = null;
});
</script>

<template>
  <figure class="viewfinder" data-viewfinder :style="{ '--viewfinder-ratio': ratio }">
    <!-- The browser's own picture-in-picture toggle stays off: the Playroom's viewfinder is the only one. -->
    <video
      ref="video"
      class="viewfinder-video"
      :class="{ 'viewfinder-mirrored': mirrored }"
      muted
      autoplay
      playsinline
      disablepictureinpicture
      aria-hidden="true"
      @loadedmetadata="measured"
      @resize="measured"
      @timeupdate="measured"
    />
    <!-- The live picture speaks for itself; the name is for assistive technology only. -->
    <figcaption class="sr-only">Camera preview</figcaption>
  </figure>
</template>

<style scoped>
.viewfinder {
  position: relative;
  margin: 0;
  aspect-ratio: var(--viewfinder-ratio);
  overflow: hidden;
  background: var(--media-surface);
}
.viewfinder-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  /* The window's corners: Firefox does not clip a transformed video to them. */
  border-radius: var(--viewfinder-video-radius, 0);
}
.viewfinder-mirrored {
  transform: scaleX(-1);
}
</style>
