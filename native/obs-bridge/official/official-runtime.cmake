# Imports only the verified official OBS DLL; no ExternalProject or OBS build.
if(OBS_BUILD_UPSTREAM OR OBS_ENABLE_MUX_SDK OR OBS_MUX_BUILD_CORE_FROM_SOURCE OR OBS_ENABLE_FULL_SDK)
  message(FATAL_ERROR "Official OBS cannot be combined with source/fork builds")
endif()
if(NOT CMAKE_GENERATOR STREQUAL "Ninja" OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Official OBS requires the independent setup-generated Ninja x64 preset")
endif()
foreach(language C CXX)
  file(TO_CMAKE_PATH "${CMAKE_${language}_COMPILER}" official_compiler)
  string(TOLOWER "${official_compiler}" official_compiler)
  if(NOT official_compiler MATCHES "/vc/tools/msvc/14[.]44[.]35207/bin/hostx64/x64/cl[.]exe$")
    message(FATAL_ERROR "Official bridge requires pinned MSVC 14.44.35207")
  endif()
endforeach()
if(NOT CMAKE_SYSTEM_VERSION STREQUAL "10.0.26100.0" OR NOT "$ENV{WindowsSDKVersion}" MATCHES "^10[.]0[.]26100[.]0")
  message(FATAL_ERROR "Official bridge requires pinned Windows SDK 10.0.26100.0")
endif()
set(official_root "${CMAKE_BINARY_DIR}/official-runtime")
if(NOT OBS_RUNTIME_DIR STREQUAL "${official_root}/bin/64bit")
  message(FATAL_ERROR "Official runtime must belong to this independent build directory")
endif()
execute_process(COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_LIST_DIR}/../../../bin/obs-bridge-official.js"
  verify-prepared "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
  RESULT_VARIABLE official_result OUTPUT_VARIABLE official_output ERROR_VARIABLE official_error)
if(NOT official_result EQUAL 0)
  message(FATAL_ERROR "Official runtime origin verification failed: ${official_output}${official_error}")
endif()
# These are ordinary incremental-build dependencies, not provenance receipts.
# Acquisition/configure and packaging still verify bytes. CONFIGURE_DEPENDS
# detects additions/removals; existing files (including Git metadata) detect edits.
file(GLOB_RECURSE official_input_dependencies CONFIGURE_DEPENDS LIST_DIRECTORIES true
  "${OBS_OFFICIAL_INPUTS_DIR}/*"
  "${CMAKE_BINARY_DIR}/official-plugin-sources/*")
file(GLOB official_recipe_dependencies CONFIGURE_DEPENDS
  "${CMAKE_CURRENT_LIST_DIR}/*"
  "${CMAKE_CURRENT_LIST_DIR}/../../../bin/obs-bridge-*.js"
  "${CMAKE_CURRENT_LIST_DIR}/../../../scripts/obs-*-inputs.json")
list(APPEND official_input_dependencies ${official_recipe_dependencies}
  "${CMAKE_CURRENT_LIST_DIR}/../../../scripts/setup-obs-bridge.ps1")
set(official_inputs_stamp "${CMAKE_BINARY_DIR}/official-inputs-verified.stamp")
# The successful configure already performed exactly this verification.
file(TOUCH "${official_inputs_stamp}")
add_custom_command(OUTPUT "${official_inputs_stamp}"
  COMMAND "${NODE_EXECUTABLE}" "${CMAKE_CURRENT_LIST_DIR}/../../../bin/obs-bridge-official.js"
    verify-prepared "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
  COMMAND "${CMAKE_COMMAND}" -E touch "${official_inputs_stamp}"
  DEPENDS ${official_input_dependencies}
  VERBATIM)
add_custom_target(obs_official_inputs DEPENDS "${official_inputs_stamp}")
file(GLOB_RECURSE official_runtime_dependencies CONFIGURE_DEPENDS LIST_DIRECTORIES true
  "${official_root}/*")
add_library(obs_official_libobs SHARED IMPORTED GLOBAL)
set_target_properties(obs_official_libobs PROPERTIES
  IMPORTED_IMPLIB "${OBS_SDK_ROOT}/lib/obs.lib"
  IMPORTED_LOCATION "${OBS_RUNTIME_DIR}/obs.dll")
set(OBS_BRIDGE_INCLUDES "${OBS_SDK_ROOT}/include")
set(OBS_BRIDGE_LIBRARY obs_official_libobs)
# No package search or SDK DLL replacement: use the verified official inputs.
if(NOT OBS_OFFICIAL_QT_DIR STREQUAL "${OBS_OFFICIAL_INPUTS_DIR}/qt6")
  message(FATAL_ERROR "Official Qt SDK must belong to the verified official inputs")
endif()
foreach(component Core Gui Widgets)
  add_library(obs_official_qt_${component} SHARED IMPORTED GLOBAL)
  set_target_properties(obs_official_qt_${component} PROPERTIES
    IMPORTED_IMPLIB "${OBS_OFFICIAL_QT_DIR}/lib/Qt6${component}.lib"
    IMPORTED_LOCATION "${OBS_RUNTIME_DIR}/Qt6${component}.dll"
    INTERFACE_INCLUDE_DIRECTORIES "${OBS_OFFICIAL_QT_DIR}/include;${OBS_OFFICIAL_QT_DIR}/include/Qt${component}"
    INTERFACE_COMPILE_OPTIONS "$<$<CXX_COMPILER_ID:MSVC>:/Zc:__cplusplus;/permissive->")
endforeach()
find_program(UPSTREAM_POWERSHELL powershell REQUIRED)
include("${CMAKE_CURRENT_LIST_DIR}/spout-build.cmake")
include("${CMAKE_CURRENT_LIST_DIR}/plugins-build.cmake")