cmake_minimum_required(VERSION 3.24)
project(nair_mux_pipe_test LANGUAGES C)

if(NOT WIN32)
  message(FATAL_ERROR "This test exercises Windows named-pipe APIs")
endif()
set(OBS_SDK_INCLUDE "" CACHE PATH "Fixed 30.2.4sl41 SDK include directory")
if(NOT EXISTS "${OBS_SDK_INCLUDE}/util/pipe.h")
  message(FATAL_ERROR "Set OBS_SDK_INCLUDE to the fixed SDK include directory")
endif()
find_package(Git REQUIRED)
set(original "${CMAKE_CURRENT_SOURCE_DIR}/upstream/pipe-windows.c")
set(drain_patch "${CMAKE_CURRENT_SOURCE_DIR}/../obs-30.2.4sl41-windows-mux-drain.patch")
file(SHA256 "${original}" original_hash)
if(NOT original_hash STREQUAL "6d81d18e02d8ff49b21d32e2d0853362aed9cc9cfb75ceb309c13dbf729595ed")
  message(FATAL_ERROR "Fixed upstream pipe-windows.c hash mismatch")
endif()
set(patched_root "${CMAKE_CURRENT_BINARY_DIR}/patched")
file(MAKE_DIRECTORY "${patched_root}/libobs/util")
configure_file("${original}" "${patched_root}/libobs/util/pipe-windows.c" COPYONLY)
configure_file("${drain_patch}"
  "${patched_root}/drain.patch" @ONLY NEWLINE_STYLE UNIX)
# Run outside the parent repository, including when its build folder is ignored.
execute_process(COMMAND "${GIT_EXECUTABLE}" --git-dir=nonexistent apply --unsafe-paths
  --directory=${patched_root} drain.patch
  WORKING_DIRECTORY "${patched_root}"
  RESULT_VARIABLE patch_result ERROR_VARIABLE patch_error)
if(NOT patch_result EQUAL 0)
  message(FATAL_ERROR "Patch application failed: ${patch_error}")
endif()
# The seam includes PIPE_IMPLEMENTATION through a compile definition.  Make
# both inputs explicit dependencies even if a compiler's include scan misses it.
set_source_files_properties(pipe-implementation.c PROPERTIES OBJECT_DEPENDS
  "${original};${patched_root}/libobs/util/pipe-windows.c")
set_source_files_properties("${original}" "${patched_root}/libobs/util/pipe-windows.c"
  PROPERTIES HEADER_FILE_ONLY TRUE)
add_library(mux-pipe-anchor SHARED anchor.c)
set_target_properties(mux-pipe-anchor PROPERTIES OUTPUT_NAME obs
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/isolated")
foreach(variant baseline patched)
  if(variant STREQUAL "baseline")
    set(pipe_source "${original}")
  else()
    set(pipe_source "${patched_root}/libobs/util/pipe-windows.c")
  endif()
  add_executable(mux-pipe-${variant} pipe-test.c support.c pipe-implementation.c "${pipe_source}")
  target_compile_definitions(mux-pipe-${variant} PRIVATE PIPE_IMPLEMENTATION="${pipe_source}")
  target_include_directories(mux-pipe-${variant} PRIVATE "${OBS_SDK_INCLUDE}" "${OBS_SDK_INCLUDE}/util")
  target_link_libraries(mux-pipe-${variant} PRIVATE mux-pipe-anchor)
  set_target_properties(mux-pipe-${variant} PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/isolated")
  target_compile_features(mux-pipe-${variant} PRIVATE c_std_11)
  target_compile_definitions(mux-pipe-${variant} PRIVATE UNICODE _UNICODE _WIN32_WINNT=0x0600)
endforeach()
include(CTest)
add_test(NAME mux-pipe-baseline-loss COMMAND mux-pipe-baseline baseline)
foreach(case drain exit stall)
  add_test(NAME mux-pipe-${case} COMMAND mux-pipe-patched ${case})
  set_tests_properties(mux-pipe-${case} PROPERTIES TIMEOUT 50)
endforeach()
set_tests_properties(mux-pipe-baseline-loss PROPERTIES TIMEOUT 15)
