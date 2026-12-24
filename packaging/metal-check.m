// Match the features used by the pinned GGML quantized text and diffusion
// stages. A virtual Mac may expose a working Metal device for the VAE only.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

int main(void) {
    @autoreleasepool {
        const char *selected = getenv("GGML_METAL_DEVICES");
        if ((selected && strcmp(selected, "0") == 0) || getenv("GGML_METAL_BF16_DISABLE")) {
            puts("CPU · Metal or BF16 disabled");
            return 0;
        }
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (!device) {
            puts("CPU · no Metal device");
        } else if ([device supportsFamily:MTLGPUFamilyApple7] ||
                   [device supportsFamily:MTLGPUFamilyMetal3]) {
            puts("Metal · compatible GPU family");
        } else {
            puts("CPU · GPU lacks required Metal operations");
        }
    }
    return 0;
}
