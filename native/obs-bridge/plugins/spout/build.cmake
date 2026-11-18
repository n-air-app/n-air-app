# The input-only adaptation is repository-owned; the SDK remains independently pinned.
set(spout_source "${CMAKE_CURRENT_LIST_DIR}/source")
set(spout_sdk "${OBS_OFFICIAL_INPUTS_DIR}/spout-sdk")
set(spout_verifier "${CMAKE_CURRENT_LIST_DIR}/../../official/obs-bridge-official.js")
add_custom_target(obs_official_spout_inputs)
add_dependencies(obs_official_spout_inputs obs_official_inputs)
add_library(obs_official_spout MODULE
  "${spout_source}/win-spout.cpp"
  "${spout_source}/win-spout-source.cpp")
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
# Deployment is serialized with the other plugins by one shared output rule.
# This avoids invalidating a Spout stamp when plugin deployment swaps the tree.