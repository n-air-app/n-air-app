/*
 * N Air headless module adapter for DistroAV/obs-ndi (GPL-2.0-or-later).
 * Runtime loading is Windows-only; the external NDI runtime is not distributed.
 */
#include <Windows.h>
#include <obs-module.h>
#include <string>
#include "plugin-main.h"

OBS_DECLARE_MODULE()
OBS_MODULE_USE_DEFAULT_LOCALE("obs-ndi", "en-US")

const NDIlib_v5 *ndiLib = nullptr;
NDIlib_find_instance_t ndi_finder = nullptr;
static HMODULE ndi_module = nullptr;

extern obs_source_info create_ndi_source_info();
extern obs_output_info create_ndi_output_info();
extern obs_source_info create_ndi_filter_info();
extern obs_source_info create_ndi_audiofilter_info();
extern obs_source_info create_alpha_filter_info();

const char *obs_module_name() { return "obs-ndi"; }
const char *obs_module_description() { return "NDI input/output integration for N Air"; }

void obs_module_unload()
{
	if (ndiLib) {
		if (ndi_finder) ndiLib->find_destroy(ndi_finder);
		ndi_finder = nullptr;
		ndiLib->destroy();
		ndiLib = nullptr;
	}
	if (ndi_module) FreeLibrary(ndi_module);
	ndi_module = nullptr;
}

bool obs_module_load()
{
	const DWORD required = GetEnvironmentVariableW(L"NDI_RUNTIME_DIR_V5", nullptr, 0);
	if (!required) {
		blog(LOG_ERROR, "[obs-ndi] NDI_RUNTIME_DIR_V5 is required");
		return false;
	}
	std::wstring directory(required, L'\0');
	const DWORD length = GetEnvironmentVariableW(L"NDI_RUNTIME_DIR_V5", directory.data(), required);
	if (!length || length >= required) {
		blog(LOG_ERROR, "[obs-ndi] Cannot read NDI runtime directory");
		return false;
	}
	directory.resize(length);
	const std::wstring library = directory + L"\\Processing.NDI.Lib.x64.dll";
	ndi_module = LoadLibraryExW(library.c_str(), nullptr,
		LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
	if (!ndi_module) {
		blog(LOG_ERROR, "[obs-ndi] Cannot load external NDI runtime (%lu)", GetLastError());
		return false;
	}
	using loader = const NDIlib_v5 *(*)(void);
	auto load = reinterpret_cast<loader>(GetProcAddress(ndi_module, "NDIlib_v5_load"));
	if (!load || !(ndiLib = load())) {
		blog(LOG_ERROR, "[obs-ndi] NDIlib_v5_load is unavailable");
		obs_module_unload();
		return false;
	}
	if (!ndiLib->initialize()) {
		blog(LOG_ERROR, "[obs-ndi] NDI initialization failed");
		ndiLib = nullptr;
		obs_module_unload();
		return false;
	}
	NDIlib_find_create_t find = {};
	find.show_local_sources = true;
	ndi_finder = ndiLib->find_create_v2(&find);
	if (!ndi_finder) {
		blog(LOG_ERROR, "[obs-ndi] NDI discovery initialization failed");
		obs_module_unload();
		return false;
	}
	auto source = create_ndi_source_info();
	auto output = create_ndi_output_info();
	auto filter = create_ndi_filter_info();
	auto audiofilter = create_ndi_audiofilter_info();
	auto alpha = create_alpha_filter_info();
	obs_register_source(&source);
	obs_register_output(&output);
	obs_register_source(&filter);
	obs_register_source(&audiofilter);
	obs_register_source(&alpha);
	blog(LOG_INFO, "[obs-ndi] External runtime initialized: %s", ndiLib->version());
	return true;
}
