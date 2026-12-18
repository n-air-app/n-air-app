#pragma once

#include <obs.h>
#include <QCoreApplication>
#include <QEvent>
#include <QObject>
#include <QThread>
#include <future>
#include <mutex>
#include <utility>

namespace bridge_qt
{
  class ObsUiTasks
  {
    QObject receiver;
    inline static std::mutex mutex;
    inline static QObject *activeReceiver = nullptr;

    static void Dispatch(obs_task_t task, void *param, bool wait)
    {
      std::unique_lock lock(mutex);
      auto *target = activeReceiver;
      if (!target)
        return;
      if (wait && QThread::currentThread() == target->thread())
      {
        lock.unlock();
        task(param);
      }
      else if (wait)
      {
        // Discarding a pending invocation on shutdown also releases its waiter.
        std::packaged_task<void()> call([task, param] { task(param); });
        auto completed = call.get_future();
        QMetaObject::invokeMethod(target, [call = std::move(call)]() mutable { call(); }, Qt::QueuedConnection);
        lock.unlock();
        completed.wait();
      }
      else
      {
        QMetaObject::invokeMethod(target, [task, param] { task(param); }, Qt::QueuedConnection);
      }
    }

  public:
    ObsUiTasks()
    {
      {
        std::lock_guard lock(mutex);
        activeReceiver = &receiver;
      }
      obs_set_ui_task_handler(Dispatch);
      // Registration queues libobs's owning-thread marker before plugins load.
      QCoreApplication::sendPostedEvents(&receiver, QEvent::MetaCall);
    }

    ~ObsUiTasks()
    {
      {
        std::lock_guard lock(mutex);
        activeReceiver = nullptr;
      }
      // Keep the registered trampoline inert while WASAPI unregisters during obs_shutdown.
      QCoreApplication::removePostedEvents(&receiver, QEvent::MetaCall);
    }
  };
}
