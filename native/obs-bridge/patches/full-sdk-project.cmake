if(OBS_ENABLE_MUX_SDK)
  ExternalProject_Add_Step(obs_mux_sdk image_source_build
    COMMAND "${CMAKE_COMMAND}" --build "${mux_binary_dir}" --target image-source
    COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/record-mux-image-source.ps1"
      -SourceDir "${OBS_MUX_SOURCE_DIR}"
      -BuiltImageSource "${mux_binary_dir}/plugins/image-source/image-source.dll"
    DEPENDEES build DEPENDERS install ALWAYS 1)
  ExternalProject_Add_Step(obs_mux_sdk image_source_deploy
    COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/deploy-mux-image-source.ps1"
      -BuiltImageSource "${mux_binary_dir}/plugins/image-source/image-source.dll"
      -OutputDir "${OBS_RUNTIME_DIR}"
    DEPENDEES install ALWAYS 1)
  # No dependency on obs_mux_sdk: building this target must not deploy an in-use runtime.
  add_custom_target(obs_mux_image_source_build
    COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${mux_prepare}" ${mux_inputs}
    COMMAND "${CMAKE_COMMAND}" --build "${mux_binary_dir}" --target image-source
    COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/record-mux-image-source.ps1"
      -SourceDir "${OBS_MUX_SOURCE_DIR}"
      -BuiltImageSource "${mux_binary_dir}/plugins/image-source/image-source.dll"
    VERBATIM)
  add_custom_target(obs_mux_image_source_deploy
    COMMAND "${MUX_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/deploy-mux-image-source.ps1"
      -BuiltImageSource "${mux_binary_dir}/plugins/image-source/image-source.dll"
      -OutputDir "${OBS_RUNTIME_DIR}"
    VERBATIM)
endif()
option(OBS_ENABLE_FULL_SDK "Opt in to isolated offline SDK plugin/helper source build" OFF)
set(OBS_FULL_SDK_SCOPE "Full" CACHE STRING "Full fails closed on missing inputs; Available is explicitly partial")
set_property(CACHE OBS_FULL_SDK_SCOPE PROPERTY STRINGS Full Available ProductPinned)
set(OBS_FULL_PRODUCT_DEPS_DIR "" CACHE PATH "Verified extracted product dependencies for ProductPinned")
set(OBS_FULL_SDK_SOURCE_DIR "" CACHE PATH "Dedicated prepared full SDK source, not mux source")
set(OBS_FULL_SDK_INPUT_REPORT "" CACHE FILEPATH "Hashed offline preparation report")
set(OBS_FULL_WINDOWS_SDK_VERSION "" CACHE STRING "Actual installed Windows SDK selected for Ninja")
if(OBS_ENABLE_FULL_SDK)
  if(NOT OBS_FULL_WINDOWS_SDK_VERSION MATCHES "^10\\.0\\.[0-9]+\\.0$")
    message(FATAL_ERROR "Set OBS_FULL_WINDOWS_SDK_VERSION to the installed Windows SDK version")
  endif()
  if(NOT OBS_FULL_SDK_SCOPE MATCHES "^(Full|Available|ProductPinned)$" OR NOT OBS_FULL_SDK_SOURCE_DIR OR NOT EXISTS "${OBS_FULL_SDK_INPUT_REPORT}")
    message(FATAL_ERROR "Run prepare-full-sdk.ps1 with explicit scope and isolated output first")
  endif()
  if(OBS_FULL_SDK_SOURCE_DIR STREQUAL OBS_MUX_SOURCE_DIR OR OBS_ENABLE_MUX_SDK)
    message(FATAL_ERROR "Full SDK opt-in must not reuse/write mux SDK source or runtime")
  endif()
  file(READ "${OBS_FULL_SDK_INPUT_REPORT}" full_report)
  string(JSON prepared_scope GET "${full_report}" requestedScope)
  string(JSON prepared_status GET "${full_report}" status)
  if(NOT prepared_scope STREQUAL OBS_FULL_SDK_SCOPE OR NOT prepared_status STREQUAL "prepared-not-built")
    message(FATAL_ERROR "Full SDK input report not prepared for requested scope")
  endif()
  set(full_verify_deps "${OBS_MUX_DEPS_DIR}")
  if(OBS_FULL_SDK_SCOPE STREQUAL "ProductPinned")
    if(NOT IS_DIRECTORY "${OBS_FULL_PRODUCT_DEPS_DIR}")
      message(FATAL_ERROR "ProductPinned requires verified product dependencies")
    endif()
    set(full_verify_deps "${OBS_FULL_PRODUCT_DEPS_DIR}")
  endif()
  find_program(FULL_SDK_POWERSHELL powershell REQUIRED)
  add_custom_target(obs_full_sdk_verify
    COMMAND "${FULL_SDK_POWERSHELL}" -NoProfile -ExecutionPolicy Bypass
      -File "${CMAKE_CURRENT_LIST_DIR}/verify-full-sdk.ps1"
      -InputReport "${OBS_FULL_SDK_INPUT_REPORT}"
      -SourceDir "${OBS_FULL_SDK_SOURCE_DIR}" -DepsDir "${full_verify_deps}"
    VERBATIM)
  include(ExternalProject)
  ExternalProject_Add(obs_full_sdk
    DEPENDS obs_full_sdk_verify
    SOURCE_DIR "${OBS_FULL_SDK_SOURCE_DIR}"
    BINARY_DIR "${CMAKE_BINARY_DIR}/full-sdk"
    DOWNLOAD_COMMAND ""
    UPDATE_COMMAND ""
    PATCH_COMMAND ""
    CMAKE_GENERATOR Ninja
    CMAKE_ARGS
      "-DCMAKE_BUILD_TYPE=RelWithDebInfo"
      "-DCMAKE_MAKE_PROGRAM=${CMAKE_MAKE_PROGRAM}"
      "-DCMAKE_C_COMPILER=${CMAKE_C_COMPILER}"
      "-DCMAKE_CXX_COMPILER=${CMAKE_CXX_COMPILER}"
      "-DCMAKE_PREFIX_PATH=${OBS_MUX_DEPS_DIR}"
      "-DNAIR_FULL_SDK_SCOPE=${OBS_FULL_SDK_SCOPE}"
      "-DNAIR_PRODUCT_DEPS=${OBS_FULL_PRODUCT_DEPS_DIR}"
      "-DCMAKE_VS_WINDOWS_TARGET_PLATFORM_VERSION=${OBS_FULL_WINDOWS_SDK_VERSION}"
    INSTALL_COMMAND ""
    LOG_CONFIGURE TRUE
    LOG_BUILD TRUE
    LOG_OUTPUT_ON_FAILURE TRUE
    BUILD_ALWAYS TRUE)
endif()
