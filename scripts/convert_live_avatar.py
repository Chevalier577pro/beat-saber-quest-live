"""Convert the downloaded CC0 Quaternius glTF into the Quest live avatar format.

Only core glTF, one skin, embedded buffers and solid material colors are used.
No proprietary asset importer or Unity editor is required.
"""
import base64
import json
import math
from pathlib import Path
import struct


def inverse(m):
    rows = [[m[c * 4 + r] for c in range(4)] + [float(r == c) for c in range(4)] for r in range(4)]
    for col in range(4):
        pivot = max(range(col, 4), key=lambda r: abs(rows[r][col]))
        rows[col], rows[pivot] = rows[pivot], rows[col]
        scale = rows[col][col]
        if abs(scale) < 1e-10:
            raise ValueError('Singular bind matrix')
        rows[col] = [v / scale for v in rows[col]]
        for row in range(4):
            if row != col:
                factor = rows[row][col]
                rows[row] = [a - factor * b for a, b in zip(rows[row], rows[col])]
    return [rows[r][c + 4] for c in range(4) for r in range(4)]


def multiply(a, b):
    return [sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


def decompose(m):
    scale = [math.sqrt(sum(m[c * 4 + r] ** 2 for r in range(3))) for c in range(3)]
    a = [[m[c * 4 + r] / scale[c] for c in range(3)] for r in range(3)]
    trace = sum(a[i][i] for i in range(3))
    if trace > 0:
        s = math.sqrt(trace + 1) * 2
        q = [(a[2][1] - a[1][2]) / s, (a[0][2] - a[2][0]) / s, (a[1][0] - a[0][1]) / s, s / 4]
    else:
        i = max(range(3), key=lambda j: a[j][j])
        j, k = (i + 1) % 3, (i + 2) % 3
        s = math.sqrt(1 + a[i][i] - a[j][j] - a[k][k]) * 2
        q = [0., 0., 0., 0.]
        q[i] = s / 4
        q[j], q[k], q[3] = (a[j][i] + a[i][j]) / s, (a[k][i] + a[i][k]) / s, (a[k][j] - a[j][k]) / s
    return m[12:15], q, scale


def convert(source, destination):
    model = json.loads(source.read_text(encoding='utf8'))
    assert len(model['skins']) == 1
    buffers = [base64.b64decode(b['uri'].split(',', 1)[1]) for b in model['buffers']]
    kinds = {5121: ('B', 1), 5123: ('H', 2), 5125: ('I', 4), 5126: ('f', 4)}
    widths = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

    def accessor(index):
        entry = model['accessors'][index]
        if 'sparse' in entry:
            raise ValueError('Sparse attributes are not supported')
        view = model['bufferViews'][entry['bufferView']]
        kind, size = kinds[entry['componentType']]
        width = widths[entry['type']]
        offset = view.get('byteOffset', 0) + entry.get('byteOffset', 0)
        stride = view.get('byteStride', size * width)
        values = [struct.unpack_from('<' + kind * width, buffers[view['buffer']], offset + i * stride)
                  for i in range(entry['count'])]
        if entry.get('normalized') and kind != 'f':
            values = [tuple(v / ((1 << (size * 8)) - 1) for v in item) for item in values]
        return values

    skin = model['skins'][0]
    joints = skin['joints']
    reflected = lambda m: [v * (-1 if (c == 0) != (r == 0) else 1)
                            for c in range(4) for r in range(4) for v in [m[c * 4 + r]]]
    bindposes = [reflected(m) for m in accessor(skin['inverseBindMatrices'])]
    worlds = [inverse(m) for m in bindposes]
    parents = {child: parent for parent, node in enumerate(model['nodes']) for child in node.get('children', [])}
    bones = []
    for i, node in enumerate(joints):
        parent = joints.index(parents[node]) if parents.get(node) in joints else -1
        local = multiply(bindposes[parent], worlds[i]) if parent >= 0 else worlds[i]
        pos, rot, scale = decompose(local)
        bones.append({'name': model['nodes'][node]['name'], 'parent': parent, 'position': pos,
                      'rotation': rot, 'scale': scale, 'bindpose': bindposes[i], 'world': worlds[i]})

    vertices, indices = [], []
    for mesh in model['meshes']:
        for primitive in mesh['primitives']:
            if primitive.get('mode', 4) != 4:
                raise ValueError('Only triangles are supported')
            attributes = primitive['attributes']
            positions, normals = accessor(attributes['POSITION']), accessor(attributes['NORMAL'])
            bone_ids, weights = accessor(attributes['JOINTS_0']), accessor(attributes['WEIGHTS_0'])
            color = model['materials'][primitive['material']]['pbrMetallicRoughness'].get('baseColorFactor', [1, 1, 1, 1])
            offset = len(vertices)
            for position, normal, ids, weight in zip(positions, normals, bone_ids, weights):
                assert abs(sum(weight) - 1) < .01 and max(ids) < len(joints)
                shade = min(1., max(.58, .8 + normal[1] * .15 - normal[2] * .1))
                # Keep glTF's linear colors: the stream's final blit converts
                # the rendered linear image to display gamma exactly once.
                rgb = [round(min(1., c * shade) * 255) for c in color[:3]] + [255]
                vertices.append(([-position[0], position[1], position[2]], [-normal[0], normal[1], normal[2]], rgb, ids, weight))
            tri = [v[0] for v in accessor(primitive['indices'])]
            for i in range(0, len(tri), 3):
                indices.extend([offset + tri[i], offset + tri[i + 2], offset + tri[i + 1]])

    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open('wb') as stream:
        stream.write(b'QLAV0001')
        stream.write(struct.pack('<III', len(bones), len(vertices), len(indices)))
        for bone in bones:
            name = bone['name'].encode('utf8')
            stream.write(struct.pack('<H', len(name)) + name + struct.pack('<h', bone['parent']))
            stream.write(struct.pack('<26f', *bone['position'], *bone['rotation'], *bone['scale'], *bone['bindpose']))
        for position, normal, color, ids, weights in vertices:
            stream.write(struct.pack('<6f4B4H4f', *position, *normal, *color, *ids, *weights))
        stream.write(struct.pack('<' + 'I' * len(indices), *indices))
    # Human-readable rig metadata helps verify the conversion and preview it.
    destination.with_suffix('.json').write_text(json.dumps({'bones': bones, 'vertices': len(vertices), 'triangles': len(indices) // 3}, indent=2))
    print(f'{destination}: {len(bones)} bones, {len(vertices)} vertices, {len(indices) // 3} triangles')


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    convert(root / 'assets/avatar/Casual_Hoodie.gltf', root / 'assets/avatar/live-avatar.bin')
