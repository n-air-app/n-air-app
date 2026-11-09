# Fixed plugin units against stock OBS SDK; no baseline DLLs or OBS rebuild.
set(plugin_verifier "${CMAKE_CURRENT_LIST_DIR}/../../../bin/obs-bridge-plugins.js")
execute_process(COMMAND "${NODE_EXECUTABLE}" "${plugin_verifier}" derive "${OBS_OFFICIAL_INPUTS_DIR}" "${CMAKE_BINARY_DIR}"
  RESULT_VARIABLE plugin_result OUTPUT_VARIABLE plugin_output ERROR_VARIABLE plugin_error)
if(NOT plugin_result EQUAL 0)
  message(FATAL_ERROR "Plugin derived source verification failed: ${plugin_output}${plugin_error}")
endif()
execute_process(COMMAND "${NODE_EXECUTABLE}" "${plugin_verifier}" origin "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
  RESULT_VARIABLE plugin_result)
if(NOT plugin_result EQUAL 0)
  message(FATAL_ERROR "Plugin build origin verification failed")
endif()
add_custom_target(obs_official_plugin_inputs
  COMMAND "${NODE_EXECUTABLE}" "${plugin_verifier}" origin "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
  VERBATIM)
set(ndi_source "${CMAKE_BINARY_DIR}/official-plugin-sources/ndi")
add_library(obs_official_ndi MODULE
  "${ndi_source}/src/plugin-main.cpp"
  "${ndi_source}/src/obs-ndi-source.cpp"
  "${ndi_source}/src/obs-ndi-output.cpp"
  "${ndi_source}/src/obs-ndi-filter.cpp"
  "${ndi_source}/src/premultiplied-alpha-filter.cpp")
target_include_directories(obs_official_ndi PRIVATE "${ndi_source}/lib/ndi")
target_compile_features(obs_official_ndi PRIVATE cxx_std_17)
target_compile_definitions(obs_official_ndi PRIVATE PLUGIN_NAME="obs-ndi" UNICODE _UNICODE)
# Keep lean Windows headers, but explicitly declare ShellExecute in acquired NDI sources.
# shellapi.h needs Windows types first; MSVC processes /FI headers in this order.
target_compile_options(obs_official_ndi PRIVATE /EHsc /FIwindows.h /FIshellapi.h)
target_link_libraries(obs_official_ndi PRIVATE "${OBS_OFFICIAL_INPUTS_DIR}/plugin-pthread/w32-pthreads.lib" shell32)
set(motion_source "${CMAKE_BINARY_DIR}/official-plugin-sources/motion")
add_library(obs_official_motion MODULE
  "${motion_source}/src/helper.c"
  "${motion_source}/src/motion-transition/motion-transition.c")
target_compile_features(obs_official_motion PRIVATE c_std_11)
foreach(plugin ndi motion)
  add_dependencies(obs_official_${plugin} obs_official_plugin_inputs)
  target_include_directories(obs_official_${plugin} PRIVATE "${OBS_SDK_ROOT}/include")
  target_compile_options(obs_official_${plugin} PRIVATE /W4 /utf-8)
  target_compile_definitions(obs_official_${plugin} PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)
  target_link_libraries(obs_official_${plugin} PRIVATE obs_official_libobs)
  set_target_properties(obs_official_${plugin} PROPERTIES PREFIX "" MSVC_RUNTIME_LIBRARY "MultiThreadedDLL"
    RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}/official-plugins>"
    LIBRARY_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}/official-plugins>")
  obs_bridge_optimize(obs_official_${plugin})
endforeach()
set_target_properties(obs_official_ndi PROPERTIES OUTPUT_NAME "obs-ndi")
set_target_properties(obs_official_motion PROPERTIES OUTPUT_NAME "motion-transition")
add_custom_target(obs_official_plugins_runtime ALL
  COMMAND "${NODE_EXECUTABLE}" "${plugin_verifier}" record "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
  DEPENDS obs_official_ndi obs_official_motion obs_official_spout_runtime
  VERBATIM)