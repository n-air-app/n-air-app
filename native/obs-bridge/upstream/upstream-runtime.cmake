# The OBS core/plugins are upstream; N Air RTVC assets use separately pinned inputs.
include_guard(GLOBAL)
if(NOT OBS_BUILD_UPSTREAM)
  return()
endif()
if(NOT WIN32 OR NOT CMAKE_GENERATOR STREQUAL "Ninja" OR NOT CMAKE_SIZEOF_VOID_P EQUAL 8)
  message(FATAL_ERROR "Upstream OBS 30.2.3 requires the setup-generated Ninja x64 preset")
endif()
foreach(language C CXX)
  file(TO_CMAKE_PATH "${CMAKE_${language}_COMPILER}" upstream_compiler)
  string(TOLOWER "${upstream_compiler}" upstream_compiler)
  if(NOT upstream_compiler MATCHES "/vc/tools/msvc/14[.]44[.]35207/bin/hostx64/x64/cl[.]exe$")
    message(FATAL_ERROR "Upstream requires the pinned MSVC 14.44.35207 x64 ${language} compiler, got: ${CMAKE_${language}_COMPILER}")
  endif()
endforeach()
if(NOT CMAKE_SYSTEM_VERSION STREQUAL "10.0.26100.0" OR NOT "$ENV{WindowsSDKVersion}" MATCHES "^10[.]0[.]26100[.]0")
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
set(OBS_UPSTREAM_RTVC_BASELINE_PACKAGE "${CMAKE_CURRENT_LIST_DIR}/../../../node_modules/obs-studio-node" CACHE PATH "Pinned N Air RTVC input package")
set(upstream_rtvc_deploy "${CMAKE_CURRENT_LIST_DIR}/../patches/deploy-mux-rtvc.ps1")
execute_process(COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
  -File "${upstream_rtvc_deploy}" -BaselinePackage "${OBS_UPSTREAM_RTVC_BASELINE_PACKAGE}"
  -OutputDir "${CMAKE_BINARY_DIR}/upstream-runtime/bin/64bit" -CheckInputsOnly
  RESULT_VARIABLE upstream_rtvc_result OUTPUT_VARIABLE upstream_rtvc_output ERROR_VARIABLE upstream_rtvc_error)
if(NOT upstream_rtvc_result EQUAL 0)
  message(FATAL_ERROR "Pinned RTVC inputs unavailable: ${upstream_rtvc_output}${upstream_rtvc_error}")
endif()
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
file(TO_CMAKE_PATH "${OBS_UPSTREAM_X86_TOOLCHAIN}" upstream_x86_toolchain)
ExternalProject_Add(obs_upstream_runtime
  SOURCE_DIR "${upstream_source}"
  BINARY_DIR "${upstream_binary}"
  DOWNLOAD_COMMAND ""
  UPDATE_COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
    -File "${upstream_prepare}" -InputsDirectory "${upstream_inputs}" -BinaryDirectory "${CMAKE_BINARY_DIR}"
  PATCH_COMMAND ""
  LOG_CONFIGURE ON
  LOG_BUILD ON
  LOG_INSTALL ON
  LOG_OUTPUT_ON_FAILURE ON
  LIST_SEPARATOR |
  CMAKE_GENERATOR "Ninja"
  CMAKE_ARGS
    "-DCMAKE_BUILD_TYPE:STRING=RelWithDebInfo"
    "-DCMAKE_C_COMPILER:FILEPATH=${CMAKE_C_COMPILER}"
    "-DCMAKE_CXX_COMPILER:FILEPATH=${CMAKE_CXX_COMPILER}"
    "-DCMAKE_MAKE_PROGRAM:FILEPATH=${CMAKE_MAKE_PROGRAM}"
    "-DNAIR_UPSTREAM_X86_TOOLCHAIN:FILEPATH=${upstream_x86_toolchain}"
    "-DCMAKE_SYSTEM_VERSION:STRING=10.0.26100.0"
    "-DCMAKE_POLICY_VERSION_MINIMUM:STRING=3.5"
    "-DOBS_CMAKE_VERSION:STRING=3.0.0"
    "-DCMAKE_PROJECT_obs-studio_INCLUDE:FILEPATH=${CMAKE_CURRENT_LIST_DIR}/headless-runtime.cmake"
    "-DENABLE_BROWSER_PANELS:BOOL=OFF"
    "-DCMAKE_INSTALL_PREFIX:PATH=${OBS_UPSTREAM_INSTALL_DIR}"
    "-DCMAKE_PREFIX_PATH:PATH=${OBS_UPSTREAM_DEPS_DIR}|${OBS_UPSTREAM_QT_DIR}"
    "-DCEF_ROOT_DIR:PATH=${OBS_UPSTREAM_CEF_DIR}"
    "-DOBS_DEPENDENCY_prebuilt_x64_HASH:STRING=773c87a0d173125ef2768aaca6f6de64a7d6053213cc9f7d3970a301152042d8"
    "-DOBS_DEPENDENCY_qt6_x64_HASH:STRING=8f459af5115ce081ae24b108712327e113893f250e14a902b1bd188b43873ed1"
    "-DOBS_DEPENDENCY_cef_x64_HASH:STRING=7480e9ed5688e09919db67237d130eef9a4c24df32ba2a7b8a5587de45ff8e69"
    "-DOBS_VERSION_OVERRIDE:STRING=30.2.3"
    "-DOBS_BUILD_NUMBER:STRING=1"
    "-DENABLE_UI:BOOL=OFF"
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
    COMMAND "${UPSTREAM_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${upstream_rtvc_deploy}" -BaselinePackage "${OBS_UPSTREAM_RTVC_BASELINE_PACKAGE}"
      -OutputDir "${OBS_RUNTIME_DIR}" -Upstream
  BUILD_BYPRODUCTS "${upstream_binary}/libobs/obs.lib" "${OBS_RUNTIME_DIR}/obs.dll")
add_library(obs_upstream_libobs SHARED IMPORTED GLOBAL)
set_target_properties(obs_upstream_libobs PROPERTIES
  IMPORTED_IMPLIB "${upstream_binary}/libobs/obs.lib"
  IMPORTED_LOCATION "${OBS_RUNTIME_DIR}/obs.dll")
add_dependencies(obs_upstream_libobs obs_upstream_runtime)
