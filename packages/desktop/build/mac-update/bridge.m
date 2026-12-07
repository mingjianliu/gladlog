// Node-API keeps this small Cocoa bridge independent of Electron's V8 ABI.
// Electron main and Sparkle both run on the AppKit main thread.
#import <Sparkle/Sparkle.h>
#include <node_api.h>

static SPUStandardUpdaterController *controller;

static napi_value check(napi_env env, napi_callback_info info) {
    napi_value argument;
    size_t count = 1;
    bool background = false;
    napi_get_cb_info(env, info, &count, &argument, NULL, NULL);
    if (count != 1 || napi_get_value_bool(env, argument, &background) != napi_ok) {
        napi_throw_type_error(env, NULL, "Expected a background-check flag");
        return NULL;
    }

    if (controller == nil) {
        controller = [[SPUStandardUpdaterController alloc] initWithStartingUpdater:NO updaterDelegate:nil userDriverDelegate:nil];
        NSError *error = nil;
        if (![controller.updater startUpdater:&error]) {
            controller = nil;
            napi_throw_error(env, NULL, error.localizedDescription.UTF8String);
            return NULL;
        }
    }
    if (background) {
        if (!controller.updater.sessionInProgress) [controller.updater checkForUpdatesInBackground];
    } else {
        [controller checkForUpdates:nil];
    }
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value callback;
    napi_create_function(env, "check", NAPI_AUTO_LENGTH, check, NULL, &callback);
    napi_set_named_property(env, exports, "check", callback);
    return exports;
}
