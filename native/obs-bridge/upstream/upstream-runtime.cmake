# Include before selecting/linking the backend SDK. No Streamlabs inputs are used.
include_guard(GLOBAL)
if(NOT OBS_BUILD_UPSTREAM)
  return()
endif()
if(NOT WIN32 OR NOT CMAKE_GENERATOR STREQUAL "Visual Studio 18 2026")
  message(FATAL_ERROR "Upstream OBS 33.0.1 requires the setup-generated VS 2026 x64 preset")
endif()
# VS may leave CMAKE_VS_PLATFORM_TOOLSET_VERSION unset when it selects the default
# installed toolset. The compiler file version (19.50.*) is not its directory version.
if(NOT CMAKE_VS_PLATFORM_NAME STREQUAL "x64" OR
   NOT CMAKE_GENERATOR_TOOLSET STREQUAL "v145,host=x64,version=14.50.35717")
  message(FATAL_ERROR "Use pinned MSVC 14.50.35717/x64; no older toolset fallback")
endif()
foreach(language C CXX)
  file(TO_CMAKE_PATH "${CMAKE_${language}_COMPILER}" upstream_compiler)
  string(TOLOWER "${upstream_compiler}" upstream_compiler)
  if(NOT upstream_compiler MATCHES "/vc/tools/msvc/14[.]50[.]35717/bin/hostx64/x64/cl[.]exe$")
    message(FATAL_ERROR "Upstream requires the pinned MSVC 14.50.35717 x64 ${language} compiler, got: ${CMAKE_${language}_COMPILER}")
  endif()
endforeach()
if(NOT CMAKE_VS_WINDOWS_TARGET_PLATFORM_VERSION STREQUAL "10.0.26100.0")
  message(FATAL_ERROR "Upstream OBS requires pinned Windows SDK 10.0.26100.0")
endif()
if(OBS_ENABLE_MUX_SDK OR OBS_MUX_BUILD_CORE_FROM_SOURCE)
  message(FATAL_ERROR "Upstream and Streamlabs mux builds cannot be combined")
endif()
foreach(input OBS_UPSTREAM_SOURCE_DIR OBS_UPSTREAM_DEPS_DIR OBS_UPSTREAM_X86_DEPS_DIR OBS_UPSTREAM_QT_DIR OBS_UPSTREAM_CEF_DIR OBS_UPSTREAM_VS_DIR)
  if(NOT IS_DIRECTORY "${${input}}")
    message(FATAL_ERROR "Missing ${input}; run explicit upstream setup")
  endif()
endforeach()
get_filename_component(upstream_inputs "${OBS_UPSTREAM_SOURCE_DIR}" DIRECTORY)
find_program(UPSTREAM_POWERSHELL powershell REQUIRED)
set(upstream_prepare "${CMAKE_CURRENT_LIST_DIR}/prepare-upstream-build.ps1")
execute_process(COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
  -File "${upstream_prepare}" -InputsDirectory "${upstream_inputs}" -BinaryDirectory "${CMAKE_BINARY_DIR}"
  RESULT_VARIABLE upstream_prepare_result OUTPUT_VARIABLE upstream_prepare_output ERROR_VARIABLE upstream_prepare_error)
if(NOT upstream_prepare_result EQUAL 0)
  message(FATAL_ERROR "Upstream build preparation failed: ${upstream_prepare_output}${upstream_prepare_error}")
endif()
set(upstream_source "${CMAKE_BINARY_DIR}/obs-source")
set(upstream_binary "${CMAKE_BINARY_DIR}/obs-build")
set(OBS_UPSTREAM_INSTALL_DIR "${CMAKE_BINARY_DIR}/upstream-runtime")
set(OBS_RUNTIME_DIR "${OBS_UPSTREAM_INSTALL_DIR}/bin/64bit")
set(OBS_UPSTREAM_INCLUDE_DIRS "${OBS_UPSTREAM_SOURCE_DIR}/libobs" "${upstream_binary}/config" "${OBS_UPSTREAM_SOURCE_DIR}/deps/w32-pthreads")
include(ExternalProject)
ExternalProject_Add(obs_upstream_runtime
  SOURCE_DIR "${upstream_source}"
  BINARY_DIR "${upstream_binary}"
  DOWNLOAD_COMMAND ""
  UPDATE_COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
    -File "${upstream_prepare}" -InputsDirectory "${upstream_inputs}" -BinaryDirectory "${CMAKE_BINARY_DIR}"
  PATCH_COMMAND ""
  LIST_SEPARATOR |
  CMAKE_GENERATOR "Visual Studio 18 2026"
  CMAKE_GENERATOR_PLATFORM "x64,version=10.0.26100.0"
  CMAKE_GENERATOR_TOOLSET "v145,host=x64,version=14.50.35717"
  CMAKE_ARGS
    "-DCMAKE_GENERATOR_INSTANCE:PATH=${OBS_UPSTREAM_VS_DIR}"
    "-DCMAKE_CONFIGURATION_TYPES:STRING=RelWithDebInfo"
    "-DCMAKE_PROJECT_obs-studio_INCLUDE:FILEPATH=${CMAKE_CURRENT_LIST_DIR}/headless-runtime.cmake"
    "-DENABLE_BROWSER_PANELS:BOOL=OFF"
    "-DCMAKE_INSTALL_PREFIX:PATH=${OBS_UPSTREAM_INSTALL_DIR}"
    "-DCMAKE_PREFIX_PATH:PATH=${OBS_UPSTREAM_DEPS_DIR}|${OBS_UPSTREAM_QT_DIR}"
    "-DCEF_ROOT_DIR:PATH=${OBS_UPSTREAM_CEF_DIR}"
    "-DOBS_DEPENDENCY_prebuilt_x64_HASH:STRING=7508972a867a0ef68c26cd8bdba61fd999edd0a92fa9eb9585774de9bf51bfbe"
    "-DOBS_DEPENDENCY_qt6_x64_HASH:STRING=78cd7a138464bb6edcdd3b85fcd63a5a7c69e369629963f3bc395bab74fb3f47"
    "-DOBS_DEPENDENCY_cef_x64_HASH:STRING=54cd191a3f56bb1f05be22b95e1fa8041061b38bd5fe94e0776fb34dd599f341"
    "-DOBS_VERSION_OVERRIDE:STRING=33.0.1"
    "-DOBS_BUILD_NUMBER:STRING=1"
    "-DENABLE_FRONTEND:BOOL=OFF"
    "-DENABLE_CORE_MODULES:BOOL=ON"
    "-DENABLE_BROWSER:BOOL=ON"
    "-DENABLE_SCRIPTING:BOOL=OFF"
    "-DENABLE_AJA:BOOL=OFF"
    "-DENABLE_DECKLINK:BOOL=OFF"
    "-DENABLE_WEBSOCKET:BOOL=OFF"
    "-DENABLE_VST:BOOL=OFF"
    "-DVIRTUALCAM_GUID:STRING=A3FCE0F5-3493-419F-958A-ABA1250EC20B"
  BUILD_COMMAND "${CMAKE_COMMAND}" --build <BINARY_DIR> --config RelWithDebInfo --parallel
  # OBS Windows shared-library RUNTIME artifacts belong to Unspecified, not
  # Runtime (the latter contains their PDBs). Install both official components.
  INSTALL_COMMAND "${CMAKE_COMMAND}" --install <BINARY_DIR> --config RelWithDebInfo --component Runtime
    COMMAND "${CMAKE_COMMAND}" --install <BINARY_DIR> --config RelWithDebInfo --component Unspecified
    COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/prune-upstream-runtime.ps1"
      -RuntimeDirectory "${OBS_UPSTREAM_INSTALL_DIR}"
    COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/install-preview-resources.ps1"
      -InputsDirectory "${upstream_inputs}" -RuntimeDirectory "${OBS_UPSTREAM_INSTALL_DIR}"
    COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/verify-upstream-runtime.ps1"
      -RuntimeDirectory "${OBS_UPSTREAM_INSTALL_DIR}" -SourceDirectory "${OBS_UPSTREAM_SOURCE_DIR}"
  BUILD_BYPRODUCTS "${upstream_binary}/libobs/RelWithDebInfo/obs.lib" "${OBS_RUNTIME_DIR}/obs.dll")
add_library(obs_upstream_libobs SHARED IMPORTED GLOBAL)
set_target_properties(obs_upstream_libobs PROPERTIES
  IMPORTED_IMPLIB "${upstream_binary}/libobs/RelWithDebInfo/obs.lib"
  IMPORTED_LOCATION "${OBS_RUNTIME_DIR}/obs.dll")
add_dependencies(obs_upstream_libobs obs_upstream_runtime)
