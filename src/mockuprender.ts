// Motor de render del mockup (WebGL). Una sola pasada de pantalla completa que:
//  1) desplaza el muestreo del arte según el mapa de relieve (displacement),
//  2) modula el color del arte con la luz/sombra de la prenda (shading),
//  3) lo compone sobre la foto por el alfa del arte.
// Sin dependencias: WebGL es nativo del browser.

const VERT = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  // la prenda y el arte están subidos con la fila 0 = arriba; mapeamos la
  // parte superior de pantalla a v=0 para que salga derecho.
  v_uv = vec2(a_pos.x * 0.5 + 0.5, 0.5 - a_pos.y * 0.5);
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_garment;
uniform sampler2D u_disp;
uniform sampler2D u_art;
uniform vec2 u_displace; // desplazamiento máximo en unidades de uv
uniform float u_shade;   // intensidad del sombreado
uniform float u_mid;     // luminancia neutra (tono base de la prenda)
void main() {
  float d = texture2D(u_disp, v_uv).r - 0.5;
  vec2 artUV = v_uv + d * u_displace;
  vec3 g = texture2D(u_garment, v_uv).rgb;
  vec4 art = texture2D(u_art, artUV);
  float lum = dot(g, vec3(0.299, 0.587, 0.114));
  float f = clamp(1.0 + (lum - u_mid) * u_shade, 0.0, 2.0);
  vec3 ink = clamp(art.rgb * f, 0.0, 1.0);
  vec3 outc = mix(g, ink, art.a);
  gl_FragColor = vec4(outc, 1.0);
}`;

export interface RenderOpts {
  displace: number; // fracción de uv (0..~0.08)
  shade: number; // 0..~1.5
  mid: number; // luminancia neutra 0..1
}

function compile(gl: WebGLRenderingContext, type: number, src: string): WebGLShader {
  const sh = gl.createShader(type)!;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(sh) || 'shader compile error');
  }
  return sh;
}

export class MockupRenderer {
  private gl: WebGLRenderingContext;
  private prog: WebGLProgram;
  private quad: WebGLBuffer;
  private texGarment: WebGLTexture;
  private texDisp: WebGLTexture;
  private texArt: WebGLTexture;
  private locPos: number;
  private uGarment: WebGLUniformLocation;
  private uDisp: WebGLUniformLocation;
  private uArt: WebGLUniformLocation;
  private uDisplace: WebGLUniformLocation;
  private uShade: WebGLUniformLocation;
  private uMid: WebGLUniformLocation;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl', {
      preserveDrawingBuffer: true, // necesario para exportar leyendo el buffer
      premultipliedAlpha: false,
      antialias: true,
    });
    if (!gl) throw new Error('WebGL no disponible');
    this.gl = gl;

    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || 'program link error');
    }
    this.prog = prog;

    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    // TRIANGLE_STRIP: (-1,-1) (1,-1) (-1,1) (1,1)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    this.locPos = gl.getAttribLocation(prog, 'a_pos');
    this.uGarment = gl.getUniformLocation(prog, 'u_garment')!;
    this.uDisp = gl.getUniformLocation(prog, 'u_disp')!;
    this.uArt = gl.getUniformLocation(prog, 'u_art')!;
    this.uDisplace = gl.getUniformLocation(prog, 'u_displace')!;
    this.uShade = gl.getUniformLocation(prog, 'u_shade')!;
    this.uMid = gl.getUniformLocation(prog, 'u_mid')!;

    this.texGarment = this.newTexture();
    this.texDisp = this.newTexture();
    this.texArt = this.newTexture();
  }

  private newTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    return tex;
  }

  private upload(tex: WebGLTexture, src: TexImageSource): void {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  }

  setGarment(src: TexImageSource): void {
    this.upload(this.texGarment, src);
  }
  setDisplacement(src: TexImageSource): void {
    this.upload(this.texDisp, src);
  }
  setArtwork(src: TexImageSource): void {
    this.upload(this.texArt, src);
  }

  render(opts: RenderOpts): void {
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texGarment);
    gl.uniform1i(this.uGarment, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texDisp);
    gl.uniform1i(this.uDisp, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.texArt);
    gl.uniform1i(this.uArt, 2);

    gl.uniform2f(this.uDisplace, opts.displace, opts.displace);
    gl.uniform1f(this.uShade, opts.shade);
    gl.uniform1f(this.uMid, opts.mid);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(this.locPos);
    gl.vertexAttribPointer(this.locPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.texGarment);
    gl.deleteTexture(this.texDisp);
    gl.deleteTexture(this.texArt);
    gl.deleteBuffer(this.quad);
    gl.deleteProgram(this.prog);
  }
}
