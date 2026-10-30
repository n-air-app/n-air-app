cmake_minimum_required(VERSION 3.24)
project(obs_bridge LANGUAGES C CXX)
if(NOT WIN32 OR NOT MSVC)
  message(FATAL_ERROR "obs-bridge requires Windows and MSVC")
endif()
set(NODE_INCLUDE_DIR "" CACHE PATH "Directory containing node_api.h (Node/Electron headers)")
set(NODE_LIBRARY "" CACHE FILEPATH "Matching x64/arm64 node.lib import library")
if(NOT EXISTS "${NODE_INCLUDE_DIR}/node_api.h" OR NOT EXISTS "${NODE_LIBRARY}")
  message(FATAL_ERROR "Set NODE_INCLUDE_DIR and NODE_LIBRARY to a matching Node/Electron SDK")
endif()
add_library(obs_bridge MODULE src/transport.cpp src/delay_load.cpp)
target_compile_features(obs_bridge PRIVATE cxx_std_17)
target_compile_definitions(obs_bridge PRIVATE NAPI_VERSION=8 WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
target_include_directories(obs_bridge PRIVATE "${NODE_INCLUDE_DIR}")
target_compile_options(obs_bridge PRIVATE /W4 /EHsc /utf-8)
target_link_libraries(obs_bridge PRIVATE "${NODE_LIBRARY}" delayimp)
target_link_options(obs_bridge PRIVATE /DELAYLOAD:node.exe)
set_target_properties(obs_bridge PROPERTIES PREFIX "" SUFFIX ".node")
set(OBS_SDK_ROOT "" CACHE PATH "Fixed libobs SDK containing include/obs.h and lib/obs.lib")
set(OBS_RUNTIME_DIR "" CACHE PATH "Matching libobs runtime directory")
option(OBS_ENABLE_MUX_SDK "Build the pinned Windows mux SDK and deploy an isolated runtime" OFF)
set(OBS_MUX_BASE_RUNTIME_DIR "${OBS_RUNTIME_DIR}" CACHE PATH "Pinned runtime input; never overwritten")
set(OBS_MUX_RUNTIME_DIR "${CMAKE_BINARY_DIR}/mux-runtime" CACHE PATH "Isolated patched runtime output")
if(OBS_ENABLE_MUX_SDK)
  set(OBS_RUNTIME_DIR "${OBS_MUX_RUNTIME_DIR}")
endif()
set(OBS_PREVIEW_RESOURCES_DIR "" CACHE PATH "Fixed OSN resources containing preview font and overflow PNGs")
if(OBS_PREVIEW_RESOURCES_DIR)
  if(NOT OBS_RUNTIME_DIR)
    message(FATAL_ERROR "Set OBS_RUNTIME_DIR before deploying preview resources")
  endif()
  file(MAKE_DIRECTORY "${OBS_RUNTIME_DIR}/resources")
  foreach(resource roboto.png overflow-night-mode.png overflow-day-mode.png)
    if(NOT EXISTS "${OBS_PREVIEW_RESOURCES_DIR}/${resource}")
      message(FATAL_ERROR "Missing preview resource: ${OBS_PREVIEW_RESOURCES_DIR}/${resource}")
    endif()
    configure_file("${OBS_PREVIEW_RESOURCES_DIR}/${resource}" "${OBS_RUNTIME_DIR}/resources/${resource}" COPYONLY)
  endforeach()
endif()
set(JSON_INCLUDE_DIR "" CACHE PATH "Directory containing nlohmann/json.hpp")
if(OBS_SDK_ROOT)
  if(NOT EXISTS "${OBS_SDK_ROOT}/include/obs.h" OR NOT EXISTS "${OBS_SDK_ROOT}/lib/obs.lib" OR NOT EXISTS "${JSON_INCLUDE_DIR}/nlohmann/json.hpp")
    message(FATAL_ERROR "Set OBS_SDK_ROOT and JSON_INCLUDE_DIR to the fixed libobs and JSON SDKs")
  endif()
  add_executable(obs_backend src/backend.cpp src/settings.cpp src/displays.cpp src/outputs.cpp src/performance.cpp src/source-cache.cpp src/source-events.cpp)
  target_compile_features(obs_backend PRIVATE cxx_std_17)
  target_compile_definitions(obs_backend PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
  target_compile_options(obs_backend PRIVATE /W4 /EHsc /utf-8)
  target_include_directories(obs_backend PRIVATE "${OBS_SDK_ROOT}/include" "${JSON_INCLUDE_DIR}")
  target_link_libraries(obs_backend PRIVATE "${OBS_SDK_ROOT}/lib/obs.lib" ole32 oleaut32 strmiids user32)
  if(EXISTS "${OBS_RUNTIME_DIR}/obs-amf-test.exe")
    foreach(helper obs-amf-test obs-qsv-test obs-nvenc-test obs-ffmpeg-mux ffmpeg ffprobe)
      if(EXISTS "${OBS_RUNTIME_DIR}/${helper}.exe")
        add_custom_command(TARGET obs_backend POST_BUILD COMMAND ${CMAKE_COMMAND} -E copy_if_different
          "${OBS_RUNTIME_DIR}/${helper}.exe" "$<TARGET_FILE_DIR:obs_backend>/${helper}.exe")
      endif()
    endforeach()
  endif()
endif()
set(OBS_MUX_SOURCE_DIR "" CACHE PATH "Dedicated fixed OBS checkout; no old experimental patches")
set(OBS_MUX_DEPS_DIR "" CACHE PATH "Matching fixed OBS build dependencies")
if(OBS_ENABLE_MUX_SDK)
  if(NOT OBS_SDK_ROOT OR NOT OBS_MUX_SOURCE_DIR OR NOT OBS_MUX_DEPS_DIR OR NOT OBS_MUX_BASE_RUNTIME_DIR)
    message(FATAL_ERROR "Mux opt-in requires OBS_SDK_ROOT, OBS_MUX_SOURCE_DIR, OBS_MUX_DEPS_DIR and OBS_MUX_BASE_RUNTIME_DIR")
  endif()
  find_program(MUX_POWERSHELL powershell REQUIRED)
  set(mux_prepare "${CMAKE_CURRENT_SOURCE_DIR}/patches/prepare-mux-sdk.ps1")
  set(mux_inputs -SourceDir "${OBS_MUX_SOURCE_DIR}" -DepsDir "${OBS_MUX_DEPS_DIR}"
    -SdkDir "${OBS_SDK_ROOT}" -RuntimeDir "${OBS_MUX_BASE_RUNTIME_DIR}")
  execute_process(COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
    -File "${mux_prepare}" ${mux_inputs}
    RESULT_VARIABLE mux_prepare_result OUTPUT_VARIABLE mux_prepare_output ERROR_VARIABLE mux_prepare_error)
  if(NOT mux_prepare_result EQUAL 0)
    message(FATAL_ERROR "Fixed mux SDK preparation failed: ${mux_prepare_output}${mux_prepare_error}")
  endif()
  message(STATUS "${mux_prepare_output}")
  include(ExternalProject)
  ExternalProject_Add(obs_mux_sdk
    SOURCE_DIR "${OBS_MUX_SOURCE_DIR}"
    BINARY_DIR "${CMAKE_BINARY_DIR}/mux-sdk"
    DOWNLOAD_COMMAND ""
    UPDATE_COMMAND ""
    PATCH_COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${mux_prepare}" ${mux_inputs} -CheckOnly
    CMAKE_GENERATOR Ninja
    CMAKE_ARGS
      "-DCMAKE_BUILD_TYPE=RelWithDebInfo"
      "-DCMAKE_MAKE_PROGRAM=${CMAKE_MAKE_PROGRAM}"
      "-DCMAKE_C_COMPILER=${CMAKE_C_COMPILER}"
      "-DCMAKE_CXX_COMPILER=${CMAKE_CXX_COMPILER}"
      "-DCMAKE_PREFIX_PATH=${OBS_MUX_DEPS_DIR}"
      "-DMATCHING_SDK=${OBS_SDK_ROOT}"
      "-DMATCHING_RUNTIME=${OBS_MUX_BASE_RUNTIME_DIR}"
    BUILD_COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${mux_prepare}" ${mux_inputs} -CheckOnly
      COMMAND "${CMAKE_COMMAND}" --build <BINARY_DIR> --target libobs
    INSTALL_COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_SOURCE_DIR}/patches/deploy-mux-runtime.ps1"
      -BaseRuntime "${OBS_MUX_BASE_RUNTIME_DIR}" -BuiltObs "<BINARY_DIR>/libobs/obs.dll"
      -OutputDir "${OBS_MUX_RUNTIME_DIR}"
    BUILD_ALWAYS TRUE)
  add_dependencies(obs_backend obs_mux_sdk)
  foreach(helper obs-amf-test obs-qsv-test obs-nvenc-test obs-ffmpeg-mux ffmpeg ffprobe)
    if(EXISTS "${OBS_MUX_BASE_RUNTIME_DIR}/${helper}.exe")
      add_custom_command(TARGET obs_backend POST_BUILD COMMAND ${CMAKE_COMMAND} -E copy_if_different
        "${OBS_MUX_BASE_RUNTIME_DIR}/${helper}.exe" "$<TARGET_FILE_DIR:obs_backend>/${helper}.exe")
    endif()
  endforeach()
endif()
include(CTest)
if(BUILD_TESTING AND OBS_SDK_ROOT)
  add_executable(event_queue_test tests/event-queue.cpp)
  target_compile_features(event_queue_test PRIVATE cxx_std_17)
  target_compile_definitions(event_queue_test PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)
  target_compile_options(event_queue_test PRIVATE /W4 /EHsc /utf-8)
  target_include_directories(event_queue_test PRIVATE src "${JSON_INCLUDE_DIR}")
  add_test(NAME event-queue COMMAND event_queue_test)
  set_tests_properties(event-queue PROPERTIES TIMEOUT 15)
  set(OBS_SDK_INCLUDE "${OBS_SDK_ROOT}/include")
  add_subdirectory(patches/pipe-test)
  add_executable(source_events_test tests/source-events.cpp src/source-events.cpp)
  target_compile_features(source_events_test PRIVATE cxx_std_17)
  target_compile_definitions(source_events_test PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)
  target_compile_options(source_events_test PRIVATE /W4 /EHsc /utf-8)
  target_include_directories(source_events_test PRIVATE src "${OBS_SDK_ROOT}/include" "${JSON_INCLUDE_DIR}")
  target_link_libraries(source_events_test PRIVATE "${OBS_SDK_ROOT}/lib/obs.lib")
  add_test(NAME source-events-contracts COMMAND source_events_test)
  set_tests_properties(source-events-contracts PROPERTIES ENVIRONMENT "PATH=${OBS_RUNTIME_DIR}\;$ENV{PATH}" TIMEOUT 30)
  add_executable(source_cache_test tests/source-cache.cpp src/source-cache.cpp)
  target_compile_features(source_cache_test PRIVATE cxx_std_17)
  target_compile_definitions(source_cache_test PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)
  target_compile_options(source_cache_test PRIVATE /W4 /EHsc /utf-8)
  target_include_directories(source_cache_test PRIVATE src "${OBS_SDK_ROOT}/include")
  target_link_libraries(source_cache_test PRIVATE "${OBS_SDK_ROOT}/lib/obs.lib")
  foreach(mode contracts plugin)
    add_test(NAME source-cache-${mode} COMMAND source_cache_test ${mode} "${OBS_RUNTIME_DIR}")
    set_tests_properties(source-cache-${mode} PROPERTIES
      ENVIRONMENT "PATH=${OBS_RUNTIME_DIR}\;$ENV{PATH}" TIMEOUT 90)
  endforeach()
endif()
find_program(NODE_EXECUTABLE node)
if(BUILD_TESTING AND NODE_EXECUTABLE)
  add_test(NAME transport COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/transport.test.cjs")
  set_tests_properties(transport PROPERTIES ENVIRONMENT "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>" TIMEOUT 60)
  if(OBS_ENABLE_MUX_SDK)
    add_test(NAME mux-sdk-setup COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/mux-sdk-setup.test.cjs")
    set_tests_properties(mux-sdk-setup PROPERTIES TIMEOUT 180 ENVIRONMENT
      "OBS_MUX_SOURCE_DIR=${OBS_MUX_SOURCE_DIR};OBS_MUX_DEPS_DIR=${OBS_MUX_DEPS_DIR};OBS_MUX_SDK_DIR=${OBS_SDK_ROOT};OBS_MUX_BASE_RUNTIME_DIR=${OBS_MUX_BASE_RUNTIME_DIR};OBS_MUX_BUILT_OBS=${CMAKE_BINARY_DIR}/mux-sdk/libobs/obs.dll")
  endif()
  if(TARGET obs_backend AND (EXISTS "${OBS_RUNTIME_DIR}/obs.dll" OR OBS_ENABLE_MUX_SDK))
    add_test(NAME source-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/source.test.cjs")
    add_test(NAME source-facade-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/source-facade.test.cjs")
    add_test(NAME source-events-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/source-events.test.cjs")
    add_test(NAME video-facade-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/video-facade.test.cjs")
    add_test(NAME audio-facade-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/audio-facade.test.cjs")
    add_test(NAME settings-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/settings.test.cjs")
    add_test(NAME outputs-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/outputs.test.cjs")
    add_test(NAME performance-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/performance.test.cjs")
    set_tests_properties(performance-libobs PROPERTIES ENVIRONMENT
      "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>;OBS_BRIDGE_BACKEND=$<TARGET_FILE:obs_backend>;OBS_BRIDGE_RUNTIME=${OBS_RUNTIME_DIR}" TIMEOUT 60)
    set_tests_properties(outputs-libobs PROPERTIES ENVIRONMENT
      "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>;OBS_BRIDGE_BACKEND=$<TARGET_FILE:obs_backend>;OBS_BRIDGE_RUNTIME=${OBS_RUNTIME_DIR}" TIMEOUT 90)
    set_tests_properties(source-libobs source-facade-libobs source-events-libobs video-facade-libobs audio-facade-libobs settings-libobs PROPERTIES ENVIRONMENT
      "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>;OBS_BRIDGE_BACKEND=$<TARGET_FILE:obs_backend>;OBS_BRIDGE_RUNTIME=${OBS_RUNTIME_DIR}" TIMEOUT 60)
  endif()
  set(ELECTRON_EXECUTABLE "" CACHE FILEPATH "Optional Electron executable for main/renderer transport tests")
  if(EXISTS "${ELECTRON_EXECUTABLE}")
    add_test(NAME transport-electron COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/electron.test.cjs")
    if(TARGET obs_backend AND (EXISTS "${OBS_RUNTIME_DIR}/obs.dll" OR OBS_ENABLE_MUX_SDK))
      add_test(NAME product-rpc-electron COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/product-rpc.test.cjs")
      set_tests_properties(product-rpc-electron PROPERTIES ENVIRONMENT
        "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>;OBS_BRIDGE_BACKEND=$<TARGET_FILE:obs_backend>;OBS_BRIDGE_RUNTIME=${OBS_RUNTIME_DIR};OBS_BRIDGE_ELECTRON=${ELECTRON_EXECUTABLE}" TIMEOUT 90)
      add_test(NAME display-libobs COMMAND "${NODE_EXECUTABLE}" --test "${CMAKE_CURRENT_SOURCE_DIR}/tests/display.test.cjs")
      set_tests_properties(display-libobs PROPERTIES ENVIRONMENT
        "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>;OBS_BRIDGE_BACKEND=$<TARGET_FILE:obs_backend>;OBS_BRIDGE_RUNTIME=${OBS_RUNTIME_DIR};OBS_BRIDGE_ELECTRON=${ELECTRON_EXECUTABLE}" TIMEOUT 60)
    endif()
    set_tests_properties(transport-electron PROPERTIES ENVIRONMENT
      "OBS_BRIDGE_ADDON=$<TARGET_FILE:obs_bridge>;OBS_BRIDGE_NODE=${NODE_EXECUTABLE};OBS_BRIDGE_ELECTRON=${ELECTRON_EXECUTABLE}" TIMEOUT 60)
  endif()
endif()
