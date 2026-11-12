# Fixed plugin units against stock OBS SDK; no baseline DLLs or OBS rebuild.
set(plugin_verifier "${CMAKE_CURRENT_LIST_DIR}/../scripts/obs-bridge-plugins.js")
set(plugin_pins_file "${CMAKE_CURRENT_LIST_DIR}/plugins-inputs.json")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${plugin_pins_file}")
file(READ "${plugin_pins_file}" plugin_pins)
string(JSON plugin_count LENGTH "${plugin_pins}" plugins)
math(EXPR plugin_last "${plugin_count} - 1")
foreach(index RANGE 0 ${plugin_last})
  string(JSON plugin GET "${plugin_pins}" plugins ${index} name)
  string(JSON ${plugin}_module GET "${plugin_pins}" plugins ${index} module)
  string(JSON unit_count LENGTH "${plugin_pins}" plugins ${index} units)
  math(EXPR unit_last "${unit_count} - 1")
  set(${plugin}_units)
  foreach(unit_index RANGE 0 ${unit_last})
    string(JSON unit GET "${plugin_pins}" plugins ${index} units ${unit_index})
    list(APPEND ${plugin}_units "${CMAKE_BINARY_DIR}/official-plugin-sources/${plugin}/${unit}")
  endforeach()
endforeach()
add_custom_target(obs_official_plugin_inputs)
add_dependencies(obs_official_plugin_inputs obs_official_inputs)
set(ndi_source "${CMAKE_BINARY_DIR}/official-plugin-sources/ndi")
add_library(obs_official_ndi MODULE ${ndi_units})
target_include_directories(obs_official_ndi PRIVATE "${ndi_source}/lib/ndi")
target_compile_features(obs_official_ndi PRIVATE cxx_std_17)
target_compile_definitions(obs_official_ndi PRIVATE PLUGIN_NAME="${ndi_module}" UNICODE _UNICODE)
# Keep lean Windows headers, but explicitly declare ShellExecute in acquired NDI sources.
# shellapi.h needs Windows types first; MSVC processes /FI headers in this order.
target_compile_options(obs_official_ndi PRIVATE /EHsc /FIwindows.h /FIshellapi.h)
target_link_libraries(obs_official_ndi PRIVATE "${OBS_OFFICIAL_INPUTS_DIR}/plugin-pthread/w32-pthreads.lib" shell32)
add_library(obs_official_motion MODULE ${motion_units})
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
set_target_properties(obs_official_ndi PROPERTIES OUTPUT_NAME "${ndi_module}")
set_target_properties(obs_official_motion PROPERTIES OUTPUT_NAME "${motion_module}")
if(OBS_BRIDGE_DEVELOPMENT)
  set(official_runtime_stamp "${CMAKE_BINARY_DIR}/development-runtime-deployed.stamp")
  add_custom_command(OUTPUT "${official_runtime_stamp}"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:obs_official_spout>"
      "${official_root}/obs-plugins/64bit/win-spout.dll"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:obs_official_ndi>"
      "${official_root}/obs-plugins/64bit/${ndi_module}.dll"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:obs_official_motion>"
      "${official_root}/obs-plugins/64bit/${motion_module}.dll"
    COMMAND "${CMAKE_COMMAND}" -E touch "${official_runtime_stamp}"
    DEPENDS obs_official_spout obs_official_ndi obs_official_motion
      "$<TARGET_FILE:obs_official_spout>" "$<TARGET_FILE:obs_official_ndi>" "$<TARGET_FILE:obs_official_motion>"
    COMMENT "Deploying built Spout, NDI and motion-transition DLLs"
    VERBATIM)
else()
set(official_runtime_stamp "${CMAKE_BINARY_DIR}/official-runtime-deployed.stamp")
add_custom_command(OUTPUT "${official_runtime_stamp}"
  COMMAND "${NODE_EXECUTABLE}" "${spout_verifier}" record-spout "${OBS_OFFICIAL_INPUTS_DIR}"
    "${official_root}" "$<TARGET_FILE:obs_official_spout>"
  COMMAND "${NODE_EXECUTABLE}" "${plugin_verifier}" record "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
  COMMAND "${CMAKE_COMMAND}" -E touch "${official_runtime_stamp}"
  DEPENDS obs_official_spout obs_official_ndi obs_official_motion
    "$<TARGET_FILE:obs_official_spout>" "$<TARGET_FILE:obs_official_ndi>" "$<TARGET_FILE:obs_official_motion>"
    "${official_inputs_stamp}" ${official_runtime_dependencies}
  COMMENT "Deploying built Spout, NDI and motion-transition DLLs (checking changed files)"
  VERBATIM)
endif()
add_custom_target(obs_official_spout_runtime ALL DEPENDS "${official_runtime_stamp}")
add_custom_target(obs_official_plugins_runtime ALL DEPENDS "${official_runtime_stamp}")