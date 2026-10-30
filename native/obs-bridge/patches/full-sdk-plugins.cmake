foreach(plugin coreaudio-encoder image-source obs-ffmpeg obs-filters obs-outputs obs-text obs-transitions obs-webrtc obs-x264 rtmp-services text-freetype2 win-capture win-wasapi)
  add_subdirectory("${plugin}")
endforeach()
