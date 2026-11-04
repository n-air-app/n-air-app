# Upstream bundles third-party DLLs only for obs-studio; headless builds need the same
# official dependency traversal after all core modules have been registered.
include_guard(GLOBAL)
include("${CMAKE_CURRENT_LIST_DIR}/ninja-compat.cmake")
if(CMAKE_SIZEOF_VOID_P EQUAL 4)
  return()
endif()
function(nair_bundle_headless_runtime)
  # MSVC 14.44 added enum-mixing warning C5287 after OBS 30 was released.
  # Retain /WX for every other warning without modifying upstream flv-mux.c.
  if(TARGET obs-outputs)
    target_compile_options(obs-outputs PRIVATE "$<$<COMPILE_LANGUAGE:C>:/wd5287>")
  endif()
  if(TARGET ftl-sdk)
    target_compile_options(ftl-sdk PRIVATE "$<$<COMPILE_LANGUAGE:C>:/wd5286>")
  endif()
  if(TARGET win-capture)
    target_compile_options(win-capture PRIVATE "$<$<COMPILE_LANGUAGE:C>:/wd5286>" "$<$<COMPILE_LANGUAGE:C>:/wd5287>")
  endif()
  # OBS 30 frontend-tools belongs to UI and is absent with ENABLE_UI=OFF.
  # Each upstream POST_BUILD command builds the same x86 Ninja tree.
  # Serialize them to avoid concurrent build graph and output writes.
  set(previous_nested_target "")
  foreach(nested_target graphics-hook get-graphics-offsets inject-helper obs-virtualcam-module)
    if(TARGET ${nested_target})
      if(previous_nested_target)
        add_dependencies(${nested_target} ${previous_nested_target})
      endif()
      set(previous_nested_target ${nested_target})
    endif()
  endforeach()
  if(TARGET obs-browser)
    # Browser source files include QApplication even with browser panels disabled.
    # Upstream otherwise links Widgets only from feature-panels.cmake.
    find_package(Qt6 REQUIRED COMPONENTS Widgets)
    target_link_libraries(obs-browser PRIVATE Qt6::Widgets)
    include("${CMAKE_CURRENT_FUNCTION_LIST_DIR}/verify-browser-qt.cmake")
    nair_verify_browser_qt()
  endif()
  # An independent executable avoids making libobs depend on plugins which link it.
  add_executable(nair-obs-runtime-bundle "${CMAKE_CURRENT_FUNCTION_LIST_DIR}/runtime-bundle.c")
  target_link_libraries(nair-obs-runtime-bundle PRIVATE OBS::libobs)
  # Match obs-studio's executable dependencies, including EXCLUDE_FROM_ALL
  # obs-browser-helper (OUTPUT_NAME obs-browser-page), before Runtime install.
  get_property(obs_executables GLOBAL PROPERTY _OBS_EXECUTABLES)
  if(obs_executables)
    add_dependencies(nair-obs-runtime-bundle ${obs_executables})
  endif()
  if(TARGET obs-browser AND NOT "obs-browser-helper" IN_LIST obs_executables)
    message(FATAL_ERROR "Upstream browser helper is missing from the runtime executable registry")
  endif()
  file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/nair-runtime-dependencies-$<CONFIG>.txt"
    CONTENT "executables=${obs_executables}\ndependencies=$<TARGET_PROPERTY:nair-obs-runtime-bundle,MANUALLY_ADDED_DEPENDENCIES>\n")
  _bundle_dependencies(nair-obs-runtime-bundle)
  # OBS does not install the official dependency package's media inspection tools.
  # Keep recording validation on the same pinned FFmpeg inputs as the runtime.
  foreach(tool ffmpeg ffprobe)
    find_program(nair_${tool} NAMES ${tool}.exe PATHS ${CMAKE_PREFIX_PATH} PATH_SUFFIXES bin NO_DEFAULT_PATH REQUIRED)
    install(PROGRAMS "${nair_${tool}}" DESTINATION bin/64bit COMPONENT Runtime)
  endforeach()
endfunction()
if(PROJECT_NAME STREQUAL "obs-studio")
  cmake_language(DEFER CALL nair_bundle_headless_runtime)
endif()
