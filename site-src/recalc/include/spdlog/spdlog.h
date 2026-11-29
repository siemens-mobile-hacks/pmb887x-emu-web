/*
 * Stands in for spdlog in the browser build of siemensfw (scripts/build-
 * recalc-wasm.sh puts this directory ahead of the real one). The library
 * only calls spdlog::info and spdlog::warn, and the page only wants the
 * formatted lines (sr_recalc hands them back as its log), so this is all of
 * spdlog the module needs. The real one brought a logger registry, a pattern
 * formatter and its own bundled {fmt} — a second formatter next to the
 * std::format eeprom.cpp already links — which was ~175 KB of the module.
 *
 * The library's messages use only std::format-compatible specs ("{}",
 * "{:08X}"); a new one that isn't fails to compile here, not at run time.
 */
#pragma once

#include <format>
#include <string>
#include <utility>

namespace spdlog {

// Defined by the glue (site-src/recalc/recalc_wasm.cpp).
void wasmLog(std::string line);

template <typename... Args>
void info(std::format_string<Args...> fmt, Args &&...args) {
	wasmLog(std::format(fmt, std::forward<Args>(args)...));
}

template <typename... Args>
void warn(std::format_string<Args...> fmt, Args &&...args) {
	wasmLog(std::format(fmt, std::forward<Args>(args)...));
}

} // namespace spdlog
