# Voice effects on the phone (VoiceFx.java): RNNoise 0.2 (xiph, BSD-3-Clause), the official release (sources + its
# model, rnnoise_data.c), fetched on the first build and checked against its SHA-256.
include(FetchContent)
set(FETCHCONTENT_QUIET ON)
FetchContent_Declare(leo_rnnoise
  URL https://github.com/xiph/rnnoise/releases/download/v0.2/rnnoise-0.2.tar.gz
  URL_HASH SHA256=90fce4b00b9ff24c08dbfe31b82ffd43bae383d85c5535676d28b0a2b11c0d37)
FetchContent_GetProperties(leo_rnnoise)
if(NOT leo_rnnoise_POPULATED)
  FetchContent_Populate(leo_rnnoise)
endif()
set(R ${leo_rnnoise_SOURCE_DIR})
add_library(leornnoise SHARED ${CMAKE_CURRENT_SOURCE_DIR}/../rnnoise_jni.c
  ${R}/src/denoise.c ${R}/src/rnn.c ${R}/src/pitch.c ${R}/src/kiss_fft.c ${R}/src/celt_lpc.c ${R}/src/nnet.c
  ${R}/src/nnet_default.c ${R}/src/parse_lpcnet_weights.c ${R}/src/rnnoise_data.c ${R}/src/rnnoise_tables.c)
target_include_directories(leornnoise PRIVATE ${R}/include ${R}/src ${CMAKE_CURRENT_SOURCE_DIR}/shim)
target_compile_definitions(leornnoise PRIVATE RNNOISE_BUILD DISABLE_DEBUG_FLOAT=1)
target_compile_options(leornnoise PRIVATE -O3)
target_link_libraries(leornnoise m log)
