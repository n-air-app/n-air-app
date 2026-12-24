set(plugin_verifier "${CMAKE_CURRENT_LIST_DIR}/obs-bridge-plugins.js")
set(deploy_registry_file "${CMAKE_CURRENT_LIST_DIR}/deploy-registry.json")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${deploy_registry_file}")
file(READ "${deploy_registry_file}" deployment_registry)
string(JSON registry_count LENGTH "${deployment_registry}" plugins)
if(registry_count LESS 1)
  message(FATAL_ERROR "Plugin deployment registry is empty")
endif()
math(EXPR registry_last "${registry_count} - 1")
add_custom_target(obs_official_plugin_inputs)
add_dependencies(obs_official_plugin_inputs obs_official_inputs)

set(compiled_plugins)
foreach(index RANGE 0 ${registry_last})
  string(JSON plugin GET "${deployment_registry}" plugins ${index} name)
  if(NOT "${plugin}" MATCHES "^[a-z0-9][a-z0-9-]*$")
    message(FATAL_ERROR "Invalid plugin name in deployment registry: ${plugin}")
  endif()
  string(JSON provider ERROR_VARIABLE provider_error GET "${deployment_registry}" plugins ${index} provider)
  if(NOT provider_error)
    if(NOT "${provider}" MATCHES "^${plugin}/.+\\.cjs$")
      message(FATAL_ERROR "Invalid plugin provider path: ${provider}")
    endif()
    set(provider_file "${CMAKE_CURRENT_LIST_DIR}/${provider}")
    if(NOT EXISTS "${provider_file}")
      message(FATAL_ERROR "Plugin provider does not exist: ${provider}")
    endif()
    get_filename_component(plugin_directory "${provider_file}" DIRECTORY)
    set(inputs_file "${plugin_directory}/inputs.json")
    if(NOT EXISTS "${inputs_file}")
      continue()
    endif()
    file(READ "${inputs_file}" plugin_inputs)
    string(JSON inputs_type ERROR_VARIABLE inputs_error TYPE "${plugin_inputs}")
    if(inputs_error OR NOT inputs_type STREQUAL "OBJECT")
      message(FATAL_ERROR "Invalid plugin inputs manifest: ${inputs_file}")
    endif()
    string(JSON target_type ERROR_VARIABLE target_error TYPE "${plugin_inputs}" target)
    if(target_error)
      continue()
    endif()
    if(NOT target_type STREQUAL "STRING")
      message(FATAL_ERROR "Invalid compiled plugin target in ${inputs_file}")
    endif()
    string(JSON ${plugin}_deploy_target GET "${plugin_inputs}" target)
    string(JSON ${plugin}_deploy_module GET "${plugin_inputs}" module)
    set(${plugin}_deploy_destination "obs-plugins/64bit/${${plugin}_deploy_module}.dll")
    set(build_definition "${plugin_directory}/build.cmake")
    if(NOT "${${plugin}_deploy_target}" MATCHES "^[A-Za-z_][A-Za-z0-9_]*$"
      OR NOT "${${plugin}_deploy_module}" MATCHES "^[a-z0-9][a-z0-9-]*$"
      OR NOT EXISTS "${build_definition}")
      message(FATAL_ERROR "Invalid compiled plugin definition: ${plugin}")
    endif()
    include("${build_definition}")
    if(NOT TARGET "${${plugin}_deploy_target}"
      OR NOT "${${plugin}_target}" STREQUAL "${${plugin}_deploy_target}"
      OR NOT "${${plugin}_module}" STREQUAL "${${plugin}_deploy_module}")
      message(FATAL_ERROR "Plugin build/deployment definition mismatch: ${plugin}")
    endif()
    add_dependencies("${${plugin}_deploy_target}" obs_official_plugin_inputs)
    list(APPEND compiled_plugins "${plugin}")
  endif()
endforeach()
if(NOT compiled_plugins)
  message(FATAL_ERROR "No compiled plugins are registered")
endif()

set(plugin_deploy_commands)
set(plugin_deploy_dependencies)
foreach(plugin IN LISTS compiled_plugins)
  list(APPEND plugin_deploy_commands
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:${${plugin}_deploy_target}>"
      "${official_root}/${${plugin}_deploy_destination}")
  list(APPEND plugin_deploy_dependencies "${${plugin}_deploy_target}" "$<TARGET_FILE:${${plugin}_deploy_target}>")
endforeach()

if(OBS_BRIDGE_DEVELOPMENT)
  set(plugin_deploy_outputs "${official_root}/obs-plugins/64bit/win-spout.dll")
  set(plugin_asset_commands)
  set(plugin_asset_dependencies)
  foreach(plugin IN LISTS compiled_plugins)
    list(APPEND plugin_deploy_outputs "${official_root}/${${plugin}_deploy_destination}")
    set(repository_source "${CMAKE_CURRENT_LIST_DIR}/${plugin}/source")
    if(EXISTS "${repository_source}")
      file(GLOB_RECURSE repository_assets CONFIGURE_DEPENDS "${repository_source}/*")
      list(APPEND plugin_asset_dependencies ${repository_assets})
      list(APPEND plugin_asset_commands
        COMMAND "${CMAKE_COMMAND}" -E copy_directory_if_different "${repository_source}/data"
          "${official_root}/data/obs-plugins/${${plugin}_deploy_module}"
        COMMAND "${CMAKE_COMMAND}" -E copy_directory_if_different "${repository_source}"
          "${official_root}/licenses/${${plugin}_deploy_module}")
    endif()
  endforeach()
  file(GLOB_RECURSE spout_assets CONFIGURE_DEPENDS "${CMAKE_CURRENT_LIST_DIR}/spout/source/data/*")
  # A new runtime directory must redeploy, even if all built DLLs are unchanged.
  set(official_runtime_stamp "${official_root}/development-runtime-deployed.stamp")
  add_custom_command(OUTPUT "${official_runtime_stamp}"
    BYPRODUCTS ${plugin_deploy_outputs}
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "$<TARGET_FILE:obs_official_spout>"
      "${official_root}/obs-plugins/64bit/win-spout.dll"
    ${plugin_deploy_commands}
    ${plugin_asset_commands}
    COMMAND "${CMAKE_COMMAND}" -E copy_directory_if_different "${CMAKE_CURRENT_LIST_DIR}/spout/source/data"
      "${official_root}/data/obs-plugins/win-spout"
    COMMAND "${CMAKE_COMMAND}" -E copy_if_different "${CMAKE_CURRENT_LIST_DIR}/spout/source/LICENSE"
      "${official_root}/licenses/spout/obs-spout2-plugin-LICENSE.txt"
    COMMAND "${CMAKE_COMMAND}" -E touch "${official_runtime_stamp}"
    DEPENDS obs_official_spout ${plugin_deploy_dependencies} "$<TARGET_FILE:obs_official_spout>"
      ${plugin_asset_dependencies} ${spout_assets} "${CMAKE_CURRENT_LIST_DIR}/spout/source/LICENSE"
    COMMENT "Deploying built plugins and repository-owned development assets"
    VERBATIM)
else()
  set(official_runtime_stamp "${CMAKE_BINARY_DIR}/official-runtime-deployed.stamp")
  add_custom_command(OUTPUT "${official_runtime_stamp}"
    COMMAND "${NODE_EXECUTABLE}" "${spout_verifier}" record-spout "${OBS_OFFICIAL_INPUTS_DIR}"
      "${official_root}" "$<TARGET_FILE:obs_official_spout>"
    COMMAND "${NODE_EXECUTABLE}" "${plugin_verifier}" record "${OBS_OFFICIAL_INPUTS_DIR}" "${official_root}"
    COMMAND "${CMAKE_COMMAND}" -E touch "${official_runtime_stamp}"
    DEPENDS obs_official_spout ${plugin_deploy_dependencies} "$<TARGET_FILE:obs_official_spout>"
      "${official_inputs_stamp}" ${official_runtime_dependencies}
    COMMENT "Deploying built Spout and registered plugin DLLs (verified)"
    VERBATIM)
endif()
add_custom_target(obs_official_spout_runtime ALL DEPENDS "${official_runtime_stamp}")
add_custom_target(obs_official_plugins_runtime ALL DEPENDS "${official_runtime_stamp}")
