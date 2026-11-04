# OBS 30's Windows modules assume a Visual Studio generator. Adapt their build
# orchestration in the binary tree without editing any verified upstream source.
include_guard(GLOBAL)
if(NOT CMAKE_GENERATOR STREQUAL "Ninja")
  message(FATAL_ERROR "The OBS 30 compatibility layer requires Ninja")
endif()
set(CMAKE_VS_WINDOWS_TARGET_PLATFORM_VERSION "10.0.26100.0")
get_filename_component(msvc_root "${CMAKE_CXX_COMPILER}" DIRECTORY)
get_filename_component(msvc_root "${msvc_root}/../../.." ABSOLUTE)
set(atl_root "${msvc_root}/atlmfc")
if(NOT EXISTS "${atl_root}/include/atlbase.h")
  # Reuse installed VS 2022 ATL only; the compiler remains pinned to 14.44.
  get_filename_component(msvc_versions "${msvc_root}" DIRECTORY)
  set(atl_root "${msvc_versions}/14.40.33807/atlmfc")
endif()
if(CMAKE_SIZEOF_VOID_P EQUAL 4)
  set(atl_arch x86)
else()
  set(atl_arch x64)
endif()
set(atl_lib "${atl_root}/lib/${atl_arch}")
if(NOT EXISTS "${atl_lib}/atls.lib")
  set(atl_lib "${atl_root}/lib/spectre/${atl_arch}")
endif()
if(NOT EXISTS "${atl_root}/include/atlbase.h" OR NOT EXISTS "${atl_lib}/atls.lib")
  message(FATAL_ERROR "OBS requires installed ATL for ${atl_arch}: ${atl_root}")
endif()
include_directories(SYSTEM "${atl_root}/include")
link_directories("${atl_lib}")
file(WRITE "${CMAKE_BINARY_DIR}/nair-atl-input.txt" "${atl_root}\n${atl_lib}\n")
set(compat_dir "${CMAKE_BINARY_DIR}/nair-cmake")
file(MAKE_DIRECTORY "${compat_dir}")
file(READ "${CMAKE_SOURCE_DIR}/cmake/windows/defaults.cmake" defaults)
string(FIND "${defaults}" "if(CMAKE_SIZEOF_VOID_P EQUAL 8)" nested_start)
if(nested_start LESS 0)
  message(FATAL_ERROR "Pinned OBS defaults no longer match")
endif()
string(SUBSTRING "${defaults}" 0 ${nested_start} defaults)
string(APPEND defaults [=[
if(CMAKE_SIZEOF_VOID_P EQUAL 8)
  execute_process(COMMAND "${CMAKE_COMMAND}" -S "${CMAKE_SOURCE_DIR}" -B "${CMAKE_SOURCE_DIR}/build_x86"
    -G Ninja "-DCMAKE_MAKE_PROGRAM:FILEPATH=${CMAKE_MAKE_PROGRAM}"
    "-DCMAKE_TOOLCHAIN_FILE:FILEPATH=${NAIR_UPSTREAM_X86_TOOLCHAIN}"
    "-DCMAKE_PROJECT_obs-studio_INCLUDE:FILEPATH=${CMAKE_PROJECT_obs-studio_INCLUDE}"
    -DCMAKE_BUILD_TYPE:STRING=RelWithDebInfo -DCMAKE_SYSTEM_VERSION:STRING=10.0.26100.0
    -DCMAKE_POLICY_VERSION_MINIMUM:STRING=3.5 -DOBS_CMAKE_VERSION:STRING=3.0.0
    "-DVIRTUALCAM_GUID:STRING=${VIRTUALCAM_GUID}" -DOBS_VERSION_OVERRIDE:STRING=30.2.3
    COMMAND_ERROR_IS_FATAL ANY)
endif()
]=])
file(WRITE "${compat_dir}/defaults.cmake" "${defaults}")
file(READ "${CMAKE_SOURCE_DIR}/cmake/windows/buildspec.cmake" buildspec)
string(REPLACE "if(CMAKE_GENERATOR_PLATFORM STREQUAL Win32)" "if(CMAKE_SIZEOF_VOID_P EQUAL 4)" buildspec "${buildspec}")
string(REPLACE "set(arch \${CMAKE_GENERATOR_PLATFORM})" "set(arch x64)" buildspec "${buildspec}")
file(WRITE "${compat_dir}/buildspec.cmake" "${buildspec}")
file(READ "${CMAKE_SOURCE_DIR}/cmake/windows/helpers.cmake" helpers)
string(REPLACE "/$<CONFIG>/\${target}32" "/\${target}32" helpers "${helpers}")
file(WRITE "${compat_dir}/helpers.cmake" "${helpers}")
list(PREPEND CMAKE_MODULE_PATH "${compat_dir}")
# OBS's absolute buildspec include and plugin checks consume this normal variable.
# Keep the actual generator cache empty and clear the compatibility value before generation.
if(CMAKE_SIZEOF_VOID_P EQUAL 4)
  set(CMAKE_GENERATOR_PLATFORM Win32)
else()
  set(CMAKE_GENERATOR_PLATFORM x64)
endif()
cmake_language(DEFER CALL unset CMAKE_GENERATOR_PLATFORM)

# Compiler checks create separate Ninja projects which must not inherit the
# Visual Studio platform used by OBS's plugin guards.
macro(try_compile)
  unset(CMAKE_GENERATOR_PLATFORM)
  _try_compile(${ARGV})
  if(CMAKE_SIZEOF_VOID_P EQUAL 4)
    set(CMAKE_GENERATOR_PLATFORM Win32)
  else()
    set(CMAKE_GENERATOR_PLATFORM x64)
  endif()
endmacro()
