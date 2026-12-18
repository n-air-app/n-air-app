#pragma once

#include <filesystem>
#if NAIR_OBS_QT_HOST
#ifndef QT_NO_KEYWORDS
#define QT_NO_KEYWORDS
#endif
#include <QApplication>
#include <QEvent>
#include <QEventLoop>
#include <QString>
#include <memory>
#include <stdexcept>
#endif

namespace bridge_qt
{
  // RPC/plugin/editor operations stay on this application's owning thread.
  class Host
  {
#if NAIR_OBS_QT_HOST
    int argc = 1;
    char name[12] = "obs_backend";
    char *argv[2] = {name, nullptr};
    std::unique_ptr<QApplication> application;
#endif
  public:
    void Initialize(const std::filesystem::path &runtime)
    {
#if NAIR_OBS_QT_HOST
      if (application)
        return;
      const auto platforms = std::filesystem::absolute(runtime / "platforms");
      if (!std::filesystem::is_regular_file(platforms / "qwindows.dll"))
        throw std::runtime_error("Verified Qt Windows platform is missing");
      // Do not honor inherited selectors/paths that load arbitrary Qt plugins.
      qputenv("QT_QPA_PLATFORM", "windows");
      qputenv("QT_QPA_PLATFORM_PLUGIN_PATH", QString::fromStdWString(platforms.wstring()).toUtf8());
      qunsetenv("QT_PLUGIN_PATH");
      qunsetenv("QT_QPA_PLATFORMTHEME");
      qunsetenv("QT_STYLE_OVERRIDE");
      qunsetenv("QT_QPA_GENERIC_PLUGINS");
      QCoreApplication::setLibraryPaths({QString::fromStdWString(std::filesystem::absolute(runtime).wstring())});
      application = std::make_unique<QApplication>(argc, argv);
      application->setQuitOnLastWindowClosed(false);
#else
      (void)runtime;
#endif
    }
  };
  inline void Pump()
  {
#if NAIR_OBS_QT_HOST
    if (!QCoreApplication::instance())
      return;
    QCoreApplication::processEvents(QEventLoop::AllEvents, 5);
    // processEvents without exec() does not reliably deliver DeferredDelete.
    QCoreApplication::sendPostedEvents(nullptr, QEvent::MetaCall);
    QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
    // VSTPlugin destruction can enqueue EditorWidget::deleteLater.
    QCoreApplication::sendPostedEvents(nullptr, QEvent::DeferredDelete);
#endif
  }
}