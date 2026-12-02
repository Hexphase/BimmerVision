#include <stdint.h>
#include <string.h>
#include "node_api.h"
#include "crc_table.h"

#if __BYTE_ORDER__ != __ORDER_LITTLE_ENDIAN__
#error Little endian archive encoder required
#endif

static uint32_t crc32_ieee(const uint8_t *data, size_t len) {
    uint32_t c = UINT32_MAX;
    while (len >= 8) {
        uint32_t lo, hi;
        memcpy(&lo, data, 4);
        memcpy(&hi, data + 4, 4);
        lo ^= c;
        c = crc_table[7][lo & 255] ^ crc_table[6][(lo >> 8) & 255] ^
            crc_table[5][(lo >> 16) & 255] ^ crc_table[4][lo >> 24] ^
            crc_table[3][hi & 255] ^ crc_table[2][(hi >> 8) & 255] ^
            crc_table[1][(hi >> 16) & 255] ^ crc_table[0][hi >> 24];
        data += 8;
        len -= 8;
    }
    while (len--) c = crc_table[0][(c ^ *data++) & 255] ^ (c >> 8);
    return ~c;
}

static napi_value fail(napi_env env, const char *message) {
    napi_throw_error(env, NULL, message);
    return NULL;
}

static bool buffer_info(napi_env env, napi_value v, void **bytes, size_t *len) {
    bool is_buffer = false;
    return napi_is_buffer(env, v, &is_buffer) == napi_ok && is_buffer &&
           napi_get_buffer_info(env, v, bytes, len) == napi_ok;
}

static napi_value encode(napi_env env, napi_callback_info info) {
    napi_value args[4], result;
    size_t argc = 4, len = 0, cap = 0;
    void *input = NULL, *output = NULL;
    double type, timestamp;
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc < 3 ||
        napi_get_value_double(env, args[0], &type) != napi_ok ||
        (type != 1 && type != 2) || !buffer_info(env, args[2], &input, &len) ||
        !len || len > (type == 1 ? 65536 : 262144))
        return fail(env, "Invalid record type or payload length");
    if (napi_get_value_double(env, args[1], &timestamp) != napi_ok ||
        !(timestamp >= 0 && timestamp <= 9007199254740991.0) ||
        (double)(uint64_t)timestamp != timestamp)
        return fail(env, "Non-exact timestamp");
    size_t required = len + 24;
    if (argc == 3) {
        if (napi_create_buffer(env, required, &output, &result) != napi_ok)
            return fail(env, "Archive buffer allocation failed");
    } else {
        result = args[3];
        if (!buffer_info(env, result, &output, &cap) || cap != required)
            return fail(env, "Archive output size mismatch");
    }
    uint8_t *out = output;
    uint32_t checksum = crc32_ieee(input, len);
    uint32_t size = (uint32_t)len;
    uint64_t time = (uint64_t)timestamp;
    memmove(out + 24, input, len);
    memcpy(out, "BVRR", 4);
    out[4] = (uint8_t)type;
    out[5] = 0;
    out[6] = 24;
    out[7] = 0;
    memcpy(out + 8, &size, 4);
    memcpy(out + 12, &time, 8);
    memcpy(out + 20, &checksum, 4);
    return result;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    if (napi_create_function(env, "encode", 6, encode, NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, "encode", fn) != napi_ok)
        return fail(env, "Archive encoder registration failed");
    return exports;
}

NAPI_MODULE(archive_native, init)
