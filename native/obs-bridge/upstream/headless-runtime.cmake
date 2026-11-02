# Upstream bundles third-party DLLs only for obs-studio; headless builds need the same
# official dependency traversal after all core modules have been registered.
include_guard(GLOBAL)
function(nair_bundle_headless_runtime)
  # Upstream adds frontend-tools with core modules even when its frontend is off.
  # Excluding its directory removes official install rules without source patches.
  get_property(headless_modules GLOBAL PROPERTY OBS_MODULES_ENABLED)
  if(TARGET frontend-tools)
    set_property(TARGET frontend-tools PROPERTY EXCLUDE_FROM_ALL TRUE)
    set_property(DIRECTORY "${CMAKE_SOURCE_DIR}/plugins/frontend-tools" PROPERTY EXCLUDE_FROM_ALL TRUE)
    list(REMOVE_ITEM headless_modules frontend-tools)
    set_property(GLOBAL PROPERTY OBS_MODULES_ENABLED "${headless_modules}")
    set_obs_core_modules()
  endif()
  # Each of these upstream POST_BUILD commands runs a separate MSBuild against
  # the same build_x86 tree. Order them to prevent concurrent ZERO_CHECK writes.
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
endfunction()
if(PROJECT_NAME STREQUAL "obs-studio")
  cmake_language(DEFER CALL nair_bundle_headless_runtime)
endif()
