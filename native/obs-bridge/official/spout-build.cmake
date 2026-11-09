# Compile only the two pinned input-plugin translation units. The upstream
# top-level recipe assumes a Streamlabs OBS source tree; never add it as-is.
set(spout_source "${OBS_OFFICIAL_INPUTS_DIR}/spout-source")
set(spout_sdk "${spout_source}/deps/Spout2")
set(spout_verifier "${CMAKE_CURRENT_LIST_DIR}/../../../bin/obs-bridge-official.js")
execute_process(COMMAND "${NODE_EXECUTABLE}" "${spout_verifier}" verify-spout-source "${OBS_OFFICIAL_INPUTS_DIR}"
  RESULT_VARIABLE spout_result OUTPUT_VARIABLE spout_output ERROR_VARIABLE spout_error)
if(NOT spout_result EQUAL 0)
  message(FATAL_ERROR "Pinned Spout source verification failed: ${spout_output}${spout_error}")
endif()
add_custom_target(obs_official_spout_inputs
  COMMAND "${NODE_EXECUTABLE}" "${spout_verifier}" verify-spout-source "${OBS_OFFICIAL_INPUTS_DIR}"
  VERBATIM)
add_library(obs_official_spout MODULE
  "${spout_source}/source/win-spout.cpp"
  "${spout_source}/source/win-spout-source.cpp")
add_dependencies(obs_official_spout obs_official_spout_inputs)
target_compile_features(obs_official_spout PRIVATE cxx_std_17)
target_compile_options(obs_official_spout PRIVATE /W4 /EHsc /utf-8)
target_compile_definitions(obs_official_spout PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX)
target_include_directories(obs_official_spout PRIVATE "${OBS_SDK_ROOT}/include" "${spout_sdk}/SPOUTSDK/SpoutLibrary")
# SpoutLibrary.h/GetSpout and the matching import library are from the same
# pinned SDK as the byte-identical helpers, not a generated shim.
target_link_directories(obs_official_spout PRIVATE "${spout_sdk}/BUILD/Binaries/x64")
target_link_libraries(obs_official_spout PRIVATE obs_official_libobs "${spout_sdk}/BUILD/Binaries/x64/SpoutLibrary.lib")
set_target_properties(obs_official_spout PROPERTIES PREFIX "" OUTPUT_NAME "win-spout"
  MSVC_RUNTIME_LIBRARY "MultiThreadedDLL"
  RUNTIME_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}/official-spout>"
  LIBRARY_OUTPUT_DIRECTORY "$<1:${CMAKE_BINARY_DIR}/official-spout>")
obs_bridge_optimize(obs_official_spout)
# Always verify/deploy, including no-op builds; POST_BUILD alone would leave a
# changed runtime unchecked. Verification never silently repairs tampering.
add_custom_target(obs_official_spout_runtime ALL
  COMMAND "${NODE_EXECUTABLE}" "${spout_verifier}" record-spout "${OBS_OFFICIAL_INPUTS_DIR}"
    "${official_root}" "$<TARGET_FILE:obs_official_spout>"
  DEPENDS obs_official_spout
  VERBATIM)